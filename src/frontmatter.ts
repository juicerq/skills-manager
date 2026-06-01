import { type } from "arktype";
import { parse as parseYaml } from "yaml";

const FENCE = "---";

const SkillFrontmatterSchema = type({
  name: "string",
  description: "string",
});

export type SkillFrontmatter = typeof SkillFrontmatterSchema.infer;

export type ParsedSkill = {
  frontmatter: SkillFrontmatter;
  body: string;
};

export function parseSkillMd(content: string): ParsedSkill {
  if (!content.startsWith(`${FENCE}\n`)) {
    throw new Error("SKILL.md is missing its opening frontmatter fence");
  }

  const closeIndex = content.indexOf(`\n${FENCE}`, FENCE.length);
  if (closeIndex === -1) {
    throw new Error("SKILL.md frontmatter fence is not terminated");
  }

  const yamlBlock = content.slice(FENCE.length + 1, closeIndex);
  const afterFence = content.slice(closeIndex + 1 + FENCE.length);
  const body = afterFence.startsWith("\n") ? afterFence.slice(1) : afterFence;

  const frontmatter = SkillFrontmatterSchema.assert(parseYaml(yamlBlock));

  return { frontmatter, body };
}
