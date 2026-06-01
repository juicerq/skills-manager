import { expect, test } from "bun:test";
import { parseSkillMd } from "@/frontmatter";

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
