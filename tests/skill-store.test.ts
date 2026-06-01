import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSkills, type SkillStoreLocation } from "@/skill-store";

const created: string[] = [];

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function skillMd(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: "${description}"\n---\n\n# ${name}\n\nbody\n`;
}

async function writeSkill(storeDir: string, name: string, description: string): Promise<void> {
  const dir = join(storeDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), skillMd(name, description));
}

async function fixture(opts: { withLock: boolean }): Promise<SkillStoreLocation> {
  const root = await mkdtemp(join(tmpdir(), "skill-store-"));
  created.push(root);

  const storeDir = join(root, "store");
  await mkdir(storeDir, { recursive: true });

  await writeSkill(storeDir, "apply-code", "Engineering method for code.");
  await writeSkill(storeDir, "grill-me", "Interview relentlessly.");
  await writeSkill(storeDir, "zeta", "Last alphabetically.");

  // A non-skill directory (no SKILL.md) must be ignored.
  await mkdir(join(storeDir, "workspace"), { recursive: true });

  const skillsLink = join(root, "skills");
  await symlink(storeDir, skillsLink);

  const lockFile = join(root, ".skill-lock.json");
  if (opts.withLock) {
    await writeFile(
      lockFile,
      JSON.stringify({ version: 3, skills: { "grill-me": { source: "mattpocock/skills" } } }),
    );
  }

  return { skillsLink, lockFile };
}

test("lists skills through the symlink, sorted, skipping non-skill directories", async () => {
  const location = await fixture({ withLock: true });

  const skills = await listSkills(location);

  expect(skills.map((skill) => skill.name)).toEqual(["apply-code", "grill-me", "zeta"]);
  expect(skills[0]?.description).toBe("Engineering method for code.");
});

test("classifies skills as external when present in the lock file, own otherwise", async () => {
  const location = await fixture({ withLock: true });

  const skills = await listSkills(location);
  const byName = new Map(skills.map((skill) => [skill.name, skill.origin]));

  expect(byName.get("grill-me")).toBe("external");
  expect(byName.get("apply-code")).toBe("own");
  expect(byName.get("zeta")).toBe("own");
});

test("treats every skill as own when no lock file exists", async () => {
  const location = await fixture({ withLock: false });

  const skills = await listSkills(location);

  expect(skills.every((skill) => skill.origin === "own")).toBe(true);
});
