import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { discoverProjects, type DiscoveryConfig } from "@/project-discovery";

const created: string[] = [];

// $TMPDIR here is "/tmp/claude-1000"; its hyphen would break the "/"<->"-"
// project-name round-trip these tests depend on, so anchor fixtures at a
// hyphen-free base instead.
const TEMP_BASE = "/tmp/projdisc";

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const now = new Date();
const daysAgo = (days: number): Date => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

function encode(path: string): string {
  return path.replaceAll("/", "-");
}

async function gitRepo(dir: string, committedAt: Date): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "README.md"), "x");

  const stamp = committedAt.toISOString();
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: stamp,
    GIT_COMMITTER_DATE: stamp,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };

  await $`git -C ${dir} init -q`.env(env).quiet();
  await $`git -C ${dir} add -A`.env(env).quiet();
  await $`git -C ${dir} commit -q -m init`.env(env).quiet();
}

async function fixture(): Promise<DiscoveryConfig> {
  const root = await mkdtemp(TEMP_BASE);
  created.push(root);

  const workspace = join(root, "ws");
  await gitRepo(join(workspace, "alpha"), now);
  await gitRepo(join(workspace, "beta"), daysAgo(2));
  await gitRepo(join(workspace, "gamma"), daysAgo(10));

  // A directory Claude was used in but that is not a git repo.
  const extra = join(root, "extra");
  await mkdir(extra, { recursive: true });
  await utimes(extra, daysAgo(5), daysAgo(5));

  const claudeProjectsDir = join(root, "claudeprojects");
  await mkdir(claudeProjectsDir, { recursive: true });
  await mkdir(join(claudeProjectsDir, encode(join(workspace, "beta"))), { recursive: true });
  await mkdir(join(claudeProjectsDir, encode(extra)), { recursive: true });
  await mkdir(join(claudeProjectsDir, encode(join(root, "ghost"))), { recursive: true });

  return { roots: [workspace], maxDepth: 3, claudeProjectsDir, pins: [], hides: [] };
}

test("ranks projects by recency, mixing git commit time and directory mtime", async () => {
  const config = await fixture();

  const projects = await discoverProjects(config);

  expect(projects.map((project) => project.name)).toEqual(["alpha", "beta", "extra", "gamma"]);
});

test("unions ~/.claude/projects directories, dedups against git discovery, drops dead paths", async () => {
  const config = await fixture();

  const projects = await discoverProjects(config);
  const names = projects.map((project) => project.name);

  expect(names.filter((name) => name === "beta")).toHaveLength(1);
  expect(names).toContain("extra");
  expect(names).not.toContain("ghost");
});

test("discovers a git repo that has no .claude directory", async () => {
  const root = await mkdtemp(TEMP_BASE);
  created.push(root);

  await gitRepo(join(root, "fresh"), now);

  const projects = await discoverProjects({
    roots: [root],
    maxDepth: 3,
    claudeProjectsDir: join(root, "claudeprojects"),
    pins: [],
    hides: [],
  });

  expect(projects.map((project) => project.name)).toContain("fresh");
});

test("honours configured roots, pinning a stale project to the top and hiding another", async () => {
  const config = await fixture();
  // gamma is the oldest (10 days) yet pinned; beta (2 days) is hidden. Both paths
  // are the real directories discovery returns, mirroring how the TUI records them.
  const gamma = await realpath(join(config.roots[0] as string, "gamma"));
  const beta = await realpath(join(config.roots[0] as string, "beta"));

  const projects = await discoverProjects({ ...config, pins: [gamma], hides: [beta] });
  const names = projects.map((project) => project.name);

  expect(names[0]).toBe("gamma");
  expect(names).not.toContain("beta");
});
