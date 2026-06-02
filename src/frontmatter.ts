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

  const frontmatter = SkillFrontmatterSchema.assert(parseFrontmatterFields(raw));

  return { frontmatter, body, raw };
}

// SKILL.md frontmatter is a flat map of `key: free-text` pairs, and descriptions
// routinely carry an unquoted `: ` (e.g. "modified, created: new"). A strict YAML
// parser reads that second colon as a nested mapping and throws. So we try YAML
// first — it keeps full fidelity for quoted values and block scalars — then fall
// back to a line-oriented reader that treats everything after the first colon as
// the literal value, which is exactly the shape this frontmatter always has.
function parseFrontmatterFields(raw: string): unknown {
  try {
    return parseYaml(raw);
  } catch {
    return parseFlatFields(raw);
  }
}

function parseFlatFields(raw: string): Record<string, string> {
  const fields: Record<string, string> = {};

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const colon = line.indexOf(":");
    if (colon === -1) continue;

    const key = line.slice(0, colon).trim();
    if (key === "") continue;

    fields[key] = unwrapScalar(line.slice(colon + 1).trim());
  }

  return fields;
}

function unwrapScalar(value: string): string {
  if (value.length >= 2) {
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
      return value.slice(1, -1);
    }
  }
  return value;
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
