import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type } from "arktype";
import { parseSkillMd } from "@/frontmatter";

export type SkillOrigin = "own" | "external";

export type Skill = {
  name: string;
  description: string;
  origin: SkillOrigin;
  path: string;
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

  const { frontmatter } = parseSkillMd(await file.text());

  return {
    name: opts.name,
    description: frontmatter.description,
    origin: opts.externalNames.has(opts.name) ? "external" : "own",
    path,
  };
}
