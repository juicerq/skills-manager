import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type } from "arktype";

// The tool's own state, kept explicit and human-editable (PRD module 7): which
// roots discovery scans, and which projects are pinned (kept prominent) or hidden
// (kept out of the list). Absent keys fall back to the defaults below — opening
// the tool with no config behaves exactly as the slice-02 hard-coded default did.
const ToolConfigSchema = type({
  "roots?": "string[]",
  "pins?": "string[]",
  "hides?": "string[]",
});

export type ToolConfig = {
  roots: string[];
  pins: string[];
  hides: string[];
};

export function defaultConfigPath(): string {
  return join(homedir(), ".config", "skills-manager", "config.json");
}

export function defaultToolConfig(): ToolConfig {
  return {
    roots: [homedir()],
    pins: [],
    hides: [],
  };
}

export async function readConfig(path: string): Promise<ToolConfig> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return defaultToolConfig();
  }

  const parsed = ToolConfigSchema.assert(await file.json());
  const defaults = defaultToolConfig();

  return {
    roots: parsed.roots ?? defaults.roots,
    pins: parsed.pins ?? defaults.pins,
    hides: parsed.hides ?? defaults.hides,
  };
}

export async function writeConfig(path: string, config: ToolConfig): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
}
