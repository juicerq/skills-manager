import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaultToolConfig, readConfig, writeConfig } from "@/config";

const created: string[] = [];

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function configPath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "config-"));
  created.push(root);

  return join(root, "nested", "config.json");
}

test("round-trips roots, pins and hides through an explicit JSON file", async () => {
  const path = await configPath();
  const config = {
    roots: ["/home/jui/projects", "/home/jui/work"],
    pins: ["/home/jui/projects/frogcast"],
    hides: ["/home/jui"],
  };

  await writeConfig(path, config);

  expect(await readConfig(path)).toEqual(config);
});

test("falls back to the default config (home root, no pins/hides) when no file exists", async () => {
  const path = await configPath();

  const config = await readConfig(path);

  expect(config).toEqual({ roots: [homedir()], pins: [], hides: [] });
});

test("fills missing keys from defaults so a partial hand-edited file still loads", async () => {
  const path = await configPath();
  await Bun.write(path, JSON.stringify({ pins: ["/home/jui/projects/jupe"] }));

  const config = await readConfig(path);

  expect(config).toEqual({
    roots: defaultToolConfig().roots,
    pins: ["/home/jui/projects/jupe"],
    hides: [],
  });
});
