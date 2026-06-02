import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkill, listSkills, type SkillStoreLocation } from "@/skill-store";
import { estimateTokens } from "@/token-metrics";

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

test("attaches description and body+references token metrics to each skill", async () => {
  const location = await fixture({ withLock: false });

  const skills = await listSkills(location);
  const applyCode = skills.find((skill) => skill.name === "apply-code");

  expect(applyCode?.tokens.description).toBe(estimateTokens("Engineering method for code."));
  expect(applyCode?.tokens.bodyAndReferences).toBeGreaterThan(0);
});

test("creates a new own-skill directory with exactly name + description frontmatter", async () => {
  const location = await fixture({ withLock: true });

  const skill = await createSkill({
    location,
    frontmatter: { name: "new-skill", description: "Freshly scaffolded." },
  });

  expect(skill.name).toBe("new-skill");
  expect(skill.origin).toBe("own");

  const content = await Bun.file(join(skill.path, "SKILL.md")).text();
  expect(content).toBe(`---\nname: new-skill\ndescription: Freshly scaffolded.\n---\n`);

  // It joins the library and so participates in the matrix/list from the start.
  expect((await listSkills(location)).map((s) => s.name)).toContain("new-skill");
});

test("refuses to overwrite a skill whose name already exists", async () => {
  const location = await fixture({ withLock: true });

  expect(() =>
    createSkill({ location, frontmatter: { name: "apply-code", description: "dup" } }),
  ).toThrow();
});

test("rejects a skill name that would escape the library via path separators", async () => {
  const location = await fixture({ withLock: false });

  expect(() =>
    createSkill({ location, frontmatter: { name: "../escape", description: "x" } }),
  ).toThrow();
});

test("rejects an empty skill name", async () => {
  const location = await fixture({ withLock: false });

  expect(() =>
    createSkill({ location, frontmatter: { name: "   ", description: "x" } }),
  ).toThrow();
});

test("body+references metric includes references/* content, not just the body", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-store-refs-"));
  created.push(root);

  const storeDir = join(root, "store");
  const skillDir = join(storeDir, "with-refs");
  await mkdir(join(skillDir, "references", "nested"), { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), skillMd("with-refs", "Has references."));
  await writeFile(join(skillDir, "references", "guide.md"), "x".repeat(400));
  await writeFile(join(skillDir, "references", "nested", "deep.md"), "y".repeat(400));

  const skillsLink = join(root, "skills");
  await symlink(storeDir, skillsLink);

  const [skill] = await listSkills({ skillsLink, lockFile: join(root, ".skill-lock.json") });

  // The two 400-char reference files alone contribute ~200 tokens, far above
  // what the tiny SKILL.md body would score on its own.
  expect(skill?.tokens.bodyAndReferences).toBeGreaterThan(150);
});
