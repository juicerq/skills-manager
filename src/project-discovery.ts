import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { $ } from "bun";

export type Project = {
  path: string;
  name: string;
  recencyMs: number;
};

export type DiscoveryConfig = {
  roots: string[];
  maxDepth: number;
  claudeProjectsDir: string;
  // Project paths kept prominent regardless of recency, and project paths kept
  // out of the list entirely (PRD module 7 / slice 13). Empty by default.
  pins: string[];
  hides: string[];
};

const SKIP_DIRS = new Set(["node_modules"]);

export function defaultDiscoveryConfig(): DiscoveryConfig {
  const home = homedir();

  return {
    roots: [home],
    maxDepth: 3,
    claudeProjectsDir: join(home, ".claude", "projects"),
    pins: [],
    hides: [],
  };
}

export async function discoverProjects(config: DiscoveryConfig): Promise<Project[]> {
  const candidates: string[] = [];

  for (const root of config.roots) {
    await scanForGit({ dir: root, depth: 0, maxDepth: config.maxDepth, found: candidates });
  }

  candidates.push(...(await readClaudeProjectPaths(config.claudeProjectsDir)));

  const hidden = new Set(config.hides);
  const pinned = new Set(config.pins);

  const byPath = new Map<string, Project>();
  await Promise.all(
    candidates.map(async (raw) => {
      const project = await describeProject(raw);
      if (project && !hidden.has(project.path)) {
        byPath.set(project.path, project);
      }
    }),
  );

  // Pinned projects sort above the rest; recency breaks ties within each group, so
  // an active project surfaces first but a pin always stays prominent.
  return [...byPath.values()].sort((a, b) => {
    const pin = Number(pinned.has(b.path)) - Number(pinned.has(a.path));

    return pin !== 0 ? pin : b.recencyMs - a.recencyMs;
  });
}

async function scanForGit(opts: {
  dir: string;
  depth: number;
  maxDepth: number;
  found: string[];
}): Promise<void> {
  const entries = await readdir(opts.dir, { withFileTypes: true }).catch(() => null);
  if (!entries) {
    return;
  }

  if (entries.some((entry) => entry.name === ".git")) {
    opts.found.push(opts.dir);
    return;
  }

  if (opts.depth >= opts.maxDepth) {
    return;
  }

  await Promise.all(
    entries
      .filter(
        (entry) => entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name),
      )
      .map((entry) =>
        scanForGit({
          dir: join(opts.dir, entry.name),
          depth: opts.depth + 1,
          maxDepth: opts.maxDepth,
          found: opts.found,
        }),
      ),
  );
}

async function readClaudeProjectPaths(claudeProjectsDir: string): Promise<string[]> {
  const entries = await readdir(claudeProjectsDir, { withFileTypes: true }).catch(() => null);
  if (!entries) {
    return [];
  }

  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name.replaceAll("-", "/"));
}

async function describeProject(rawPath: string): Promise<Project | null> {
  // Claude Code encodes a project path by replacing every "/" with "-"; the decode
  // above is lossy for paths containing "-", so a bad decode resolves to nothing here
  // and is dropped, while git discovery still finds the real directory.
  const path = await realpath(rawPath).catch(() => null);
  if (!path) {
    return null;
  }

  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory()) {
    return null;
  }

  const commit = await lastCommitMs(path);

  return {
    path,
    name: basename(path),
    recencyMs: commit ?? info.mtimeMs,
  };
}

async function lastCommitMs(path: string): Promise<number | null> {
  const result = await $`git -C ${path} log -1 --format=%ct`.quiet().nothrow();
  if (result.exitCode !== 0) {
    return null;
  }

  const seconds = Number(result.text().trim());
  if (!Number.isFinite(seconds)) {
    return null;
  }

  return seconds * 1000;
}
