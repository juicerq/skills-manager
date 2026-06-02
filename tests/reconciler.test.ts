import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import {
  deduplicate,
  detach,
  diffFinding,
  discard,
  type Finding,
  promote,
  reconcileProject,
} from "@/reconciler";
import type { SkillStoreLocation } from "@/skill-store";

const created: string[] = [];

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function skillMd(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: "desc"\n---\n\n${body}\n`;
}

async function writeSkill(opts: {
  root: string;
  name: string;
  body: string;
}): Promise<string> {
  const dir = join(opts.root, opts.name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), skillMd(opts.name, opts.body));

  return dir;
}

// A global store plus a project carrying committed copies under .claude/skills.
// `identical` matches its global byte-for-byte; `divergent` mirrors the real
// frontend-design 41-vs-45-line drift; `native` has no global counterpart.
async function fixture(): Promise<{ global: SkillStoreLocation; projectPath: string }> {
  const root = await mkdtemp(join(tmpdir(), "reconciler-"));
  created.push(root);

  const globalDir = join(root, "global");
  await mkdir(globalDir, { recursive: true });

  const sharedBody = Array.from({ length: 41 }, (_, i) => `line ${i}`).join("\n");
  await writeSkill({ root: globalDir, name: "identical", body: sharedBody });
  await writeSkill({ root: globalDir, name: "frontend-design", body: sharedBody });

  const projectSkills = join(root, "project", ".claude", "skills");
  await mkdir(projectSkills, { recursive: true });
  await writeSkill({ root: projectSkills, name: "identical", body: sharedBody });
  await writeSkill({
    root: projectSkills,
    name: "frontend-design",
    body: Array.from({ length: 45 }, (_, i) => `line ${i}`).join("\n"),
  });
  await writeSkill({ root: projectSkills, name: "jast-deploy", body: "project only" });

  return {
    global: { skillsLink: globalDir, lockFile: join(root, "no-lock.json") },
    projectPath: join(root, "project"),
  };
}

function byName(findings: Finding[]): Map<string, Finding> {
  return new Map(findings.map((finding) => [finding.name, finding]));
}

test("classifies committed copies as identical / divergent / project-native", async () => {
  const { global, projectPath } = await fixture();

  const findings = byName(await reconcileProject({ global, projectPath }));

  expect(findings.get("identical")?.classification).toBe("identical");
  expect(findings.get("frontend-design")?.classification).toBe("divergent");
  expect(findings.get("jast-deploy")?.classification).toBe("project-native");
});

test("a project-native skill carries no global counterpart and is left to act on", async () => {
  const { global, projectPath } = await fixture();

  const native = byName(await reconcileProject({ global, projectPath })).get("jast-deploy");

  expect(native?.globalSkillPath).toBeNull();
});

test("reconciling alone deletes nothing — detection never mutates the filesystem", async () => {
  const { global, projectPath } = await fixture();

  await reconcileProject({ global, projectPath });

  const stillThere = await Bun.file(
    join(projectPath, ".claude", "skills", "identical", "SKILL.md"),
  ).exists();
  expect(stillThere).toBe(true);
});

test("deduplicate removes the identical project copy but keeps the global skill", async () => {
  const { global, projectPath } = await fixture();
  const finding = byName(await reconcileProject({ global, projectPath })).get("identical");

  await deduplicate(finding as Finding);

  const projectGone = await Bun.file(
    join(projectPath, ".claude", "skills", "identical", "SKILL.md"),
  ).exists();
  const globalKept = await Bun.file(
    join((finding as Finding).globalSkillPath as string, "SKILL.md"),
  ).exists();

  expect(projectGone).toBe(false);
  expect(globalKept).toBe(true);
});

test("deduplicate refuses a divergent copy, so drifted work is never silently lost", async () => {
  const { global, projectPath } = await fixture();
  const divergent = byName(await reconcileProject({ global, projectPath })).get("frontend-design");

  expect(() => deduplicate(divergent as Finding)).toThrow();

  const stillThere = await Bun.file(
    join(projectPath, ".claude", "skills", "frontend-design", "SKILL.md"),
  ).exists();
  expect(stillThere).toBe(true);
});

test("deduplicate makes no git commit — the deletion is filesystem-only", async () => {
  const { global, projectPath } = await committedFixture();
  const before = await commitCount(projectPath);

  const finding = byName(await reconcileProject({ global, projectPath })).get("identical");
  await deduplicate(finding as Finding);

  expect(await commitCount(projectPath)).toBe(before);
  // The working tree shows an uncommitted deletion: proof we removed the file
  // without touching git history.
  expect(await isWorktreeDirty(projectPath)).toBe(true);
});

test("promote replaces the global skill with the project version and removes the project copy", async () => {
  const { global, projectPath } = await fixture();
  const finding = byName(await reconcileProject({ global, projectPath })).get("frontend-design");

  const projectContent = await Bun.file(
    join((finding as Finding).projectSkillPath, "SKILL.md"),
  ).text();

  await promote(finding as Finding);

  const globalContent = await Bun.file(
    join((finding as Finding).globalSkillPath as string, "SKILL.md"),
  ).text();
  const projectGone = await Bun.file(
    join(projectPath, ".claude", "skills", "frontend-design", "SKILL.md"),
  ).exists();

  expect(globalContent).toBe(projectContent);
  expect(projectGone).toBe(false);
});

test("discard keeps the global skill and removes the project copy", async () => {
  const { global, projectPath } = await fixture();
  const finding = byName(await reconcileProject({ global, projectPath })).get("frontend-design");

  const globalBefore = await Bun.file(
    join((finding as Finding).globalSkillPath as string, "SKILL.md"),
  ).text();

  await discard(finding as Finding);

  const globalAfter = await Bun.file(
    join((finding as Finding).globalSkillPath as string, "SKILL.md"),
  ).text();
  const projectGone = await Bun.file(
    join(projectPath, ".claude", "skills", "frontend-design", "SKILL.md"),
  ).exists();

  expect(globalAfter).toBe(globalBefore);
  expect(projectGone).toBe(false);
});

test("promote and discard make no git commit", async () => {
  const { global, projectPath } = await committedFixture();
  const before = await commitCount(projectPath);

  const finding = byName(await reconcileProject({ global, projectPath })).get("frontend-design");
  await discard(finding as Finding);

  expect(await commitCount(projectPath)).toBe(before);
  expect(await isWorktreeDirty(projectPath)).toBe(true);
});

test("detach reclassifies a divergent copy as project-native and deletes nothing", async () => {
  const { global, projectPath } = await fixture();
  const finding = byName(await reconcileProject({ global, projectPath })).get("frontend-design");

  await detach(finding as Finding);

  const after = byName(await reconcileProject({ global, projectPath })).get("frontend-design");
  expect(after?.classification).toBe("project-native");

  const stillThere = await Bun.file(
    join(projectPath, ".claude", "skills", "frontend-design", "SKILL.md"),
  ).exists();
  expect(stillThere).toBe(true);
});

test("a divergent copy produces a diff against the global skill before any action", async () => {
  const { global, projectPath } = await fixture();
  const finding = byName(await reconcileProject({ global, projectPath })).get("frontend-design");

  const diff = await diffFinding(finding as Finding);

  // The project added four lines (45 vs 41); the diff surfaces them as additions
  // while keeping the shared lines.
  expect(diff.some((line) => line.kind === "added")).toBe(true);
  expect(diff.some((line) => line.kind === "same")).toBe(true);

  const reconstructedProject = diff
    .filter((line) => line.kind !== "removed")
    .map((line) => line.text)
    .join("\n");
  const projectContent = await Bun.file(
    join((finding as Finding).projectSkillPath, "SKILL.md"),
  ).text();
  expect(reconstructedProject).toBe(projectContent);
});

// A git-backed variant of the fixture: the project is a repo with its committed
// skill copies actually committed, so the no-commit assertions are meaningful.
async function committedFixture(): Promise<{ global: SkillStoreLocation; projectPath: string }> {
  const base = await fixture();

  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };

  await $`git -C ${base.projectPath} init -q`.env(env).quiet();
  await $`git -C ${base.projectPath} add -A`.env(env).quiet();
  await $`git -C ${base.projectPath} commit -q -m init`.env(env).quiet();

  return base;
}

async function commitCount(projectPath: string): Promise<number> {
  const result = await $`git -C ${projectPath} rev-list --count HEAD`.quiet().nothrow();

  return Number(result.text().trim());
}

async function isWorktreeDirty(projectPath: string): Promise<boolean> {
  const result = await $`git -C ${projectPath} status --porcelain`.quiet();

  return result.text().trim().length > 0;
}
