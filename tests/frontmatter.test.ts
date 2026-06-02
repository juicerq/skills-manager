import { expect, test } from "bun:test";
import { parseSkillMd, renderFrontmatter, scaffoldSkillMd, serializeSkillMd } from "@/frontmatter";

test("parses name and description from minimal frontmatter", () => {
  const parsed = parseSkillMd(
    `---\nname: testing\ndescription: "Bun and ghostapi tests."\n---\n\n# Body\n`,
  );

  expect(parsed.frontmatter.name).toBe("testing");
  expect(parsed.frontmatter.description).toBe("Bun and ghostapi tests.");
});

test("preserves the body after the closing fence", () => {
  const parsed = parseSkillMd(`---\nname: x\ndescription: "d"\n---\n\n# Heading\n\nLine\n`);

  expect(parsed.body).toBe("\n# Heading\n\nLine\n");
});

test("throws when the opening fence is missing", () => {
  expect(() => parseSkillMd("# no frontmatter\n")).toThrow();
});

test("throws when frontmatter lacks a required field", () => {
  expect(() => parseSkillMd(`---\nname: x\n---\n\nbody\n`)).toThrow();
});

test("round-trips a canonical skill byte-for-byte", () => {
  const content = `---\nname: testing\ndescription: "Bun and ghostapi tests."\n---\n\n# Body\n\nA line.\n`;

  expect(serializeSkillMd(parseSkillMd(content))).toBe(content);
});

test("round-trips an unquoted description with embedded quotes and dashes byte-for-byte", () => {
  // Mirrors a real skill (e.g. agent-browser): a plain scalar holding `"…"` and
  // em-dashes that a naive YAML re-emit would re-quote. Raw preservation must keep it.
  const content = `---\nname: agent-browser\ndescription: Drive a real browser — use "test the app" or "log in as a user" phrasing.\n---\n\nBody stays put.\n`;

  expect(serializeSkillMd(parseSkillMd(content))).toBe(content);
});

test("parses a description whose free text contains a colon", () => {
  const parsed = parseSkillMd(
    `---\nname: review-wt\ndescription: Revisa tudo que está em aberto no working tree (modificado, criado: novo)\n---\n\nBody\n`,
  );

  expect(parsed.frontmatter.name).toBe("review-wt");
  expect(parsed.frontmatter.description).toBe(
    "Revisa tudo que está em aberto no working tree (modificado, criado: novo)",
  );
});

test("round-trips a colon-bearing unquoted description byte-for-byte", () => {
  const content = `---\nname: review-wt\ndescription: Revisa o working tree: modificado, criado, deletado.\n---\n\nBody.\n`;

  expect(serializeSkillMd(parseSkillMd(content))).toBe(content);
});

test("a body-only edit leaves the original frontmatter bytes untouched", () => {
  const parsed = parseSkillMd(
    `---\nname: x\ndescription: kept verbatim\n---\nold body\n`,
  );

  const serialized = serializeSkillMd({ raw: parsed.raw, body: "new body\n" });

  expect(serialized).toBe(`---\nname: x\ndescription: kept verbatim\n---\nnew body\n`);
});

test("renderFrontmatter emits canonical YAML that re-parses to the edited values", () => {
  const raw = renderFrontmatter({ name: "x", description: 'has a "quote" and: a colon' });
  const reparsed = parseSkillMd(serializeSkillMd({ raw, body: "body\n" }));

  expect(reparsed.frontmatter).toEqual({ name: "x", description: 'has a "quote" and: a colon' });
});

test("scaffolds exactly name + description frontmatter with an empty body", () => {
  const content = scaffoldSkillMd({ name: "my-skill", description: "Does a thing." });

  expect(content).toBe(`---\nname: my-skill\ndescription: Does a thing.\n---\n`);

  const parsed = parseSkillMd(content);
  expect(parsed.frontmatter).toEqual({ name: "my-skill", description: "Does a thing." });
  expect(parsed.body).toBe("");
});
