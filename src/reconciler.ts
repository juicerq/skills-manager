import { cp, readdir, rm, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  type SkillStoreLocation,
  listSkills,
  projectSkillLocation,
} from "@/skill-store";

// A project copy that byte-for-byte matches the global skill is redundant and can
// be deduplicated; one that differs has drifted and needs a resolution; one with
// no global counterpart is a legitimate project-native skill, left alone.
export type Classification = "identical" | "divergent" | "project-native";

export type Finding = {
  name: string;
  classification: Classification;
  // The committed copy at `<project>/.claude/skills/<name>`.
  projectSkillPath: string;
  // The canonical global skill it shadows, or null for a project-native skill.
  globalSkillPath: string | null;
};

export type DiffLine = {
  kind: "same" | "added" | "removed";
  text: string;
};

// Detaching a divergent copy records the decision in the project itself: a marker
// inside the skill directory tells future reconciliations to treat it as a
// legitimate project-native skill instead of re-flagging it as drift.
const DETACH_MARKER = ".skills-manager-native";

export async function reconcileProject(opts: {
  global: SkillStoreLocation;
  projectPath: string;
}): Promise<Finding[]> {
  const [globalSkills, projectSkills] = await Promise.all([
    listSkills(opts.global),
    listProjectCommittedSkills(opts.projectPath),
  ]);

  const globalByName = new Map(globalSkills.map((skill) => [skill.name, skill.path]));

  return Promise.all(
    projectSkills.map((skill) => classify({ skill, globalByName })),
  );
}

async function classify(opts: {
  skill: { name: string; path: string };
  globalByName: Map<string, string>;
}): Promise<Finding> {
  const globalSkillPath = opts.globalByName.get(opts.skill.name) ?? null;
  const detached = await Bun.file(join(opts.skill.path, DETACH_MARKER)).exists();

  if (detached || !globalSkillPath) {
    return {
      name: opts.skill.name,
      classification: "project-native",
      projectSkillPath: opts.skill.path,
      globalSkillPath: null,
    };
  }

  const identical = await directoriesIdentical(opts.skill.path, globalSkillPath);

  return {
    name: opts.skill.name,
    classification: identical ? "identical" : "divergent",
    projectSkillPath: opts.skill.path,
    globalSkillPath,
  };
}

// One keystroke removes a redundant copy — but only after re-confirming it is
// still byte-identical, so a copy that drifted since the finding was computed is
// never silently deleted. Filesystem-only: the project copy leaves the working
// tree, git history is untouched.
export async function deduplicate(finding: Finding): Promise<void> {
  if (finding.classification !== "identical" || !finding.globalSkillPath) {
    throw new Error(`Refusing to deduplicate "${finding.name}": it is not an identical copy`);
  }

  if (!(await directoriesIdentical(finding.projectSkillPath, finding.globalSkillPath))) {
    throw new Error(`Refusing to deduplicate "${finding.name}": it has diverged from the global skill`);
  }

  await rm(finding.projectSkillPath, { recursive: true, force: true });
}

// Promote the drifted project version to become the canonical global skill, then
// remove the now-redundant project copy. Global is replaced wholesale (stale
// files dropped) so it equals the project version exactly. Filesystem-only.
export async function promote(finding: Finding): Promise<void> {
  if (!finding.globalSkillPath) {
    throw new Error(`Cannot promote "${finding.name}": it has no global counterpart`);
  }

  await rm(finding.globalSkillPath, { recursive: true, force: true });
  await cp(finding.projectSkillPath, finding.globalSkillPath, { recursive: true });
  await rm(finding.projectSkillPath, { recursive: true, force: true });
}

// Keep the global skill, drop the drifted project copy. Filesystem-only.
export async function discard(finding: Finding): Promise<void> {
  if (!finding.globalSkillPath) {
    throw new Error(`Cannot discard "${finding.name}": it has no global counterpart to keep`);
  }

  await rm(finding.projectSkillPath, { recursive: true, force: true });
}

// Reclassify a drifted copy as a legitimate project-native skill: it keeps its
// content and stops being flagged as drift. Deletes nothing.
export async function detach(finding: Finding): Promise<void> {
  await Bun.write(join(finding.projectSkillPath, DETACH_MARKER), "");
}

// A divergent copy is shown against the global skill before any resolution, so the
// author decides what to keep. The diff is line-level over the SKILL.md content —
// where drift actually shows (e.g. frontend-design's 41-vs-45 lines).
export async function diffFinding(finding: Finding): Promise<DiffLine[]> {
  if (!finding.globalSkillPath) {
    throw new Error(`Cannot diff "${finding.name}": it has no global counterpart`);
  }

  const [global, project] = await Promise.all([
    Bun.file(join(finding.globalSkillPath, "SKILL.md")).text(),
    Bun.file(join(finding.projectSkillPath, "SKILL.md")).text(),
  ]);

  return lineDiff(global, project);
}

async function listProjectCommittedSkills(
  projectPath: string,
): Promise<{ name: string; path: string }[]> {
  const location = projectSkillLocation(projectPath);

  const dir = await stat(location.skillsLink).catch(() => null);
  if (!dir?.isDirectory()) {
    return [];
  }

  return listSkills(location);
}

async function directoriesIdentical(a: string, b: string): Promise<boolean> {
  const [filesA, filesB] = await Promise.all([listFilesRecursive(a), listFilesRecursive(b)]);

  if (filesA.length !== filesB.length || filesA.some((file, index) => file !== filesB[index])) {
    return false;
  }

  const comparisons = await Promise.all(
    filesA.map(async (rel) => {
      const [bytesA, bytesB] = await Promise.all([
        Bun.file(join(a, rel)).bytes(),
        Bun.file(join(b, rel)).bytes(),
      ]);

      return bytesEqual(bytesA, bytesB);
    }),
  );

  return comparisons.every(Boolean);
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

// Classic LCS line diff: old = global, new = project. Lines only in global read as
// removed (lost if the project version wins), lines only in the project read as
// added (the drift). Optimal enough for displaying skill drift.
function lineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const m = a.length;
  const n = b.length;

  const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    // i and i+1 are both within [0, m], so these rows always exist; `?? []` only
    // satisfies the index-access checker without ever allocating.
    const row = lcs[i] ?? [];
    const below = lcs[i + 1] ?? [];
    for (let j = n - 1; j >= 0; j--) {
      row[j] =
        a[i] === b[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, row[j + 1] ?? 0);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const below = lcs[i + 1] ?? [];
    const row = lcs[i] ?? [];

    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((below[j] ?? 0) >= (row[j + 1] ?? 0)) {
      out.push({ kind: "removed", text: a[i] ?? "" });
      i++;
    } else {
      out.push({ kind: "added", text: b[j] ?? "" });
      j++;
    }
  }

  while (i < m) {
    out.push({ kind: "removed", text: a[i] ?? "" });
    i++;
  }

  while (j < n) {
    out.push({ kind: "added", text: b[j] ?? "" });
    j++;
  }

  return out;
}
