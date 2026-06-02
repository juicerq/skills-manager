import { type } from "arktype";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const FENCE = "---";

const SkillFrontmatterSchema = type({
  name: "string",
  description: "string",
});

export type SkillFrontmatter = typeof SkillFrontmatterSchema.infer;

export type ParsedSkill = {
  frontmatter: SkillFrontmatter;
  body: string;
  // The YAML text exactly as it sat between the fences. Kept verbatim so a
  // round-trip preserves the author's original quoting/spacing byte-for-byte;
  // only an actual metadata edit re-renders it (see renderFrontmatter).
  raw: string;
};

export function parseSkillMd(content: string): ParsedSkill {
  if (!content.startsWith(`${FENCE}\n`)) {
    throw new Error("SKILL.md is missing its opening frontmatter fence");
  }

  const closeIndex = content.indexOf(`\n${FENCE}`, FENCE.length);
  if (closeIndex === -1) {
    throw new Error("SKILL.md frontmatter fence is not terminated");
  }

  const raw = content.slice(FENCE.length + 1, closeIndex);
  const afterFence = content.slice(closeIndex + 1 + FENCE.length);
  const body = afterFence.startsWith("\n") ? afterFence.slice(1) : afterFence;

  const frontmatter = SkillFrontmatterSchema.assert(parseYaml(raw));

  return { frontmatter, body, raw };
}

export function serializeSkillMd(skill: { raw: string; body: string }): string {
  return `${FENCE}\n${skill.raw}\n${FENCE}\n${skill.body}`;
}

// Canonical YAML for a freshly-edited (or scaffolded) frontmatter: name then
// description, never line-folded. Used only when the metadata actually changed,
// so unedited files keep their original bytes through serializeSkillMd.
export function renderFrontmatter(frontmatter: SkillFrontmatter): string {
  return stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd();
}

// A freshly-created skill: exactly name + description frontmatter and an empty
// body, ready for the author to start writing in the editor (PRD module 1).
export function scaffoldSkillMd(frontmatter: SkillFrontmatter): string {
  return serializeSkillMd({ raw: renderFrontmatter(frontmatter), body: "" });
}
