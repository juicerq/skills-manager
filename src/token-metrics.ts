const CHARS_PER_TOKEN = 4;

// A lightweight heuristic, not a real tokenizer: roughly four characters per
// token. Exact tokenization is out of scope (PRD) — this only needs to be
// stable and cheap so skills can be compared against each other by weight.
export function estimateTokens(text: string): number {
  const normalized = text.trim();
  if (normalized.length === 0) {
    return 0;
  }

  return Math.ceil(normalized.length / CHARS_PER_TOKEN);
}
