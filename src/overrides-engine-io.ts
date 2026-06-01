import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type } from "arktype";
import {
  type LocalOverridesWrite,
  OverrideValueSchema,
  type ProjectSettings,
  type SkillOverrides,
  type UserOverridesWrite,
} from "@/overrides-engine";

const SettingsSchema = type({
  "+": "delete",
  "skillOverrides?": { "[string]": OverrideValueSchema },
});

export type OverridesLocation = {
  userSettings: string;
};

export function globalOverridesLocation(): OverridesLocation {
  return {
    userSettings: join(homedir(), ".claude", "settings.json"),
  };
}

export async function readUserOverrides(location: OverridesLocation): Promise<SkillOverrides | null> {
  return readOverrides(location.userSettings);
}

export async function readProjectSettings(projectPath: string): Promise<ProjectSettings> {
  const claudeDir = join(projectPath, ".claude");

  const [project, local] = await Promise.all([
    readOverrides(join(claudeDir, "settings.json")),
    readOverrides(join(claudeDir, "settings.local.json")),
  ]);

  return { path: projectPath, project, local };
}

export async function writeUserOverrides(
  location: OverridesLocation,
  write: UserOverridesWrite,
): Promise<void> {
  await mkdir(join(location.userSettings, ".."), { recursive: true });

  const existing = await readRawSettings(location.userSettings);
  const next = { ...existing, skillOverrides: write.skillOverrides };

  await Bun.write(location.userSettings, `${JSON.stringify(next, null, 2)}\n`);
}

export async function writeProjectLocalOverrides(write: LocalOverridesWrite): Promise<void> {
  const claudeDir = join(write.projectPath, ".claude");
  const file = join(claudeDir, "settings.local.json");

  await mkdir(claudeDir, { recursive: true });

  const existing = await readRawSettings(file);
  const next = { ...existing, skillOverrides: write.skillOverrides };

  await Bun.write(file, `${JSON.stringify(next, null, 2)}\n`);
}

async function readRawSettings(file: string): Promise<Record<string, unknown>> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    return {};
  }

  return handle.json();
}

async function readOverrides(file: string): Promise<SkillOverrides | null> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    return null;
  }

  const settings = SettingsSchema.assert(await handle.json());

  return settings.skillOverrides ?? null;
}
