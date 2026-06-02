import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type } from "arktype";
import { type ParsedSkill, type SkillFrontmatter, parseSkillMd, scaffoldSkillMd } from "@/frontmatter";
import { estimateTokens } from "@/token-metrics";

export type SkillOrigin = "own" | "external";

export type SkillTokens = {
  // Paid in every project where the skill is visible (always loaded).
  description: number;
  // Paid only when the skill is invoked (SKILL.md body + references/*).
  bodyAndReferences: number;
};

export type Skill = {
  name: string;
  description: string;
  origin: SkillOrigin;
  path: string;
  tokens: SkillTokens;
};

export type SkillStoreLocation = {
  skillsLink: string;
  lockFile: string;
};

const SkillLockSchema = type({
  skills: {
    "[string]": "unknown",
  },
});

export function globalSkillLocation(): SkillStoreLocation {
  const home = homedir();

  return {
    skillsLink: join(home, ".claude", "skills"),
    lockFile: join(home, ".agents", ".skill-lock.json"),
  };
}

// The project scope of the same store: skills committed into a project live at
// `<project>/.claude/skills/<name>`, with no lock file of their own (they are not
// external installs). The reconciler reads project-committed skills through this
// rather than re-walking the filesystem itself (PRD module 6).
export function projectSkillLocation(projectPath: string): SkillStoreLocation {
  return {
    skillsLink: join(projectPath, ".claude", "skills"),
    lockFile: join(projectPath, ".claude", ".skill-lock.json"),
  };
}

export async function listSkills(location: SkillStoreLocation): Promise<Skill[]> {
  const skillsDir = await realpath(location.skillsLink);
  const externalNames = await readExternalNames(location.lockFile);
  const entries = await readdir(skillsDir, { withFileTypes: true });

  const skills = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => readSkill({ skillsDir, name: entry.name, externalNames })),
  );

  return skills
    .filter((skill): skill is Skill => skill !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The TUI editor needs the full body + verbatim frontmatter, which the Skill
// summary omits; this is the read half of the content-editing gateway.
export async function readSkillContent(skillPath: string): Promise<ParsedSkill> {
  return parseSkillMd(await Bun.file(join(skillPath, "SKILL.md")).text());
}

// Writes back to the one canonical SKILL.md. skill.path is already the realpath
// behind the ~/.claude/skills symlink, so this targets the single global copy —
// the tool never forks a per-project content variant.
export async function writeSkillContent(opts: { skillPath: string; content: string }): Promise<void> {
  await Bun.write(join(opts.skillPath, "SKILL.md"), opts.content);
}

// Scaffolds a new own-skill in the canonical global library: its directory name
// is the skill name (matching how listSkills derives names from directories), so
// the name doubles as a path segment and must not escape the library. The tool
// never writes skill copies inside projects, so this only ever targets global.
export async function createSkill(opts: {
  location: SkillStoreLocation;
  frontmatter: SkillFrontmatter;
}): Promise<Skill> {
  const name = opts.frontmatter.name.trim();
  if (name.length === 0) {
    throw new Error("Skill name cannot be empty");
  }

  if (name.includes("/") || name.includes("\\")) {
    throw new Error("Skill name cannot contain path separators");
  }

  const skillsDir = await realpath(opts.location.skillsLink);
  const path = join(skillsDir, name);

  if (await Bun.file(join(path, "SKILL.md")).exists()) {
    throw new Error(`A skill named "${name}" already exists`);
  }

  await Bun.write(
    join(path, "SKILL.md"),
    scaffoldSkillMd({ name, description: opts.frontmatter.description }),
  );

  const externalNames = await readExternalNames(opts.location.lockFile);
  const skill = await readSkill({ skillsDir, name, externalNames });
  if (!skill) {
    throw new Error(`Failed to read back the new skill "${name}"`);
  }

  return skill;
}

async function readExternalNames(lockFile: string): Promise<Set<string>> {
  const file = Bun.file(lockFile);
  if (!(await file.exists())) {
    return new Set();
  }

  const lock = SkillLockSchema.assert(await file.json());

  return new Set(Object.keys(lock.skills));
}

async function readSkill(opts: {
  skillsDir: string;
  name: string;
  externalNames: Set<string>;
}): Promise<Skill | null> {
  const path = join(opts.skillsDir, opts.name);
  const file = Bun.file(join(path, "SKILL.md"));
  if (!(await file.exists())) {
    return null;
  }

  const { frontmatter, body } = parseSkillMd(await file.text());
  const referencesText = await readReferencesText(path);

  return {
    name: opts.name,
    description: frontmatter.description,
    origin: opts.externalNames.has(opts.name) ? "external" : "own",
    path,
    tokens: {
      description: estimateTokens(frontmatter.description),
      bodyAndReferences: estimateTokens(`${body}\n${referencesText}`),
    },
  };
}

// A skill is the whole directory: invoking it loads the SKILL.md body plus any
// references/* files, so the body+references metric must read them too.
async function readReferencesText(skillPath: string): Promise<string> {
  const referencesDir = join(skillPath, "references");

  const entries = await readdir(referencesDir, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );

  const texts = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => Bun.file(join(entry.parentPath, entry.name)).text()),
  );

  return texts.join("\n");
}
