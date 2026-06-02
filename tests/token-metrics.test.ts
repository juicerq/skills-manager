import { expect, test } from "bun:test";
import { estimateTokens } from "@/token-metrics";

test("estimates a stable token count for a known input", () => {
  // 40 visible characters at ~4 chars/token → 10.
  expect(estimateTokens("a".repeat(40))).toBe(10);
});

test("rounds partial tokens up so short text is never free", () => {
  expect(estimateTokens("hello")).toBe(2);
});

test("ignores surrounding whitespace", () => {
  expect(estimateTokens("   hello   ")).toBe(estimateTokens("hello"));
});

test("counts empty or whitespace-only text as zero", () => {
  expect(estimateTokens("")).toBe(0);
  expect(estimateTokens("   \n  ")).toBe(0);
});

test("grows monotonically with longer text", () => {
  expect(estimateTokens("a".repeat(100))).toBeGreaterThan(estimateTokens("a".repeat(50)));
});
