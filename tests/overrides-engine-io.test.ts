import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  globalOverridesLocation,
  readProjectSettings,
  readUserOverrides,
  writeProjectLocalOverrides,
  writeUserOverrides,
} from "@/overrides-engine-io";

const created: string[] = [];

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tmpRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "overrides-io-"));
  created.push(root);

  return root;
}

async function writeSettings(file: string, content: unknown): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, JSON.stringify(content));
}

test("reads skillOverrides from user settings, ignoring unrelated keys", async () => {
  const root = await tmpRoot();
  const userSettings = join(root, "settings.json");
  await writeSettings(userSettings, {
    model: "opus",
    permissions: { defaultMode: "auto" },
    skillOverrides: { "apply-code": "on", "grill-me": "off" },
  });

  const overrides = await readUserOverrides({ userSettings });

  expect(overrides).toEqual({ "apply-code": "on", "grill-me": "off" });
});

test("returns null when the user settings file is missing or has no skillOverrides", async () => {
  const root = await tmpRoot();

  const missing = await readUserOverrides({ userSettings: join(root, "settings.json") });
  expect(missing).toBeNull();

  const noOverrides = join(root, "bare.json");
  await writeSettings(noOverrides, { model: "opus" });
  expect(await readUserOverrides({ userSettings: noOverrides })).toBeNull();
});

test("reads both project settings files into their precedence layers", async () => {
  const root = await tmpRoot();
  const claudeDir = join(root, ".claude");
  await writeSettings(join(claudeDir, "settings.json"), {
    skillOverrides: { "apply-code": "name-only" },
  });
  await writeSettings(join(claudeDir, "settings.local.json"), {
    extraKey: true,
    skillOverrides: { "apply-code": "on" },
  });

  const settings = await readProjectSettings(root);

  expect(settings).toEqual({
    path: root,
    project: { "apply-code": "name-only" },
    local: { "apply-code": "on" },
  });
});

test("leaves absent project layers as null", async () => {
  const root = await tmpRoot();

  const settings = await readProjectSettings(root);

  expect(settings).toEqual({ path: root, project: null, local: null });
});

test("creates .claude/settings.local.json on demand with the complete object", async () => {
  const root = await tmpRoot();

  await writeProjectLocalOverrides({
    projectPath: root,
    skillOverrides: { a: "on", b: "off" },
  });

  const settings = await readProjectSettings(root);
  expect(settings.local).toEqual({ a: "on", b: "off" });
});

test("preserves unrelated keys already present in the local settings file", async () => {
  const root = await tmpRoot();
  const file = join(root, ".claude", "settings.local.json");
  await writeSettings(file, {
    model: "opus",
    permissions: { defaultMode: "auto" },
    skillOverrides: { a: "off" },
  });

  await writeProjectLocalOverrides({ projectPath: root, skillOverrides: { a: "on", b: "off" } });

  const written = await Bun.file(file).json();
  expect(written).toEqual({
    model: "opus",
    permissions: { defaultMode: "auto" },
    skillOverrides: { a: "on", b: "off" },
  });
});

test("writes user-level overrides as the complete object, creating the file on demand", async () => {
  const root = await tmpRoot();
  const userSettings = join(root, ".claude", "settings.json");

  await writeUserOverrides({ userSettings }, { skillOverrides: { a: "off", b: "on" } });

  expect(await readUserOverrides({ userSettings })).toEqual({ a: "off", b: "on" });
});

test("preserves unrelated keys when writing user-level overrides", async () => {
  const root = await tmpRoot();
  const userSettings = join(root, "settings.json");
  await writeSettings(userSettings, {
    model: "opus",
    permissions: { defaultMode: "auto" },
    skillOverrides: { a: "on" },
  });

  await writeUserOverrides({ userSettings }, { skillOverrides: { a: "off", b: "on" } });

  expect(await Bun.file(userSettings).json()).toEqual({
    model: "opus",
    permissions: { defaultMode: "auto" },
    skillOverrides: { a: "off", b: "on" },
  });
});

test("globalOverridesLocation points at the user's ~/.claude/settings.json", () => {
  const location = globalOverridesLocation();

  expect(location.userSettings.endsWith("/.claude/settings.json")).toBe(true);
});
