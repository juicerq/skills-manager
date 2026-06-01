import { expect, test } from "bun:test";
import {
  applyToggle,
  computeMatrix,
  type EffectiveState,
  type ProjectSettings,
} from "@/overrides-engine";

function project(overrides: Partial<Omit<ProjectSettings, "path">> = {}): ProjectSettings {
  return { path: "/p", project: null, local: null, ...overrides };
}

function statesFor(inputs: Parameters<typeof computeMatrix>[0]): Record<string, EffectiveState> {
  const matrix = computeMatrix(inputs);
  const first = matrix[0];
  if (!first) {
    throw new Error("expected at least one project in the matrix");
  }

  return first.states;
}

test("reflects each of the four effective states declared at the user level", () => {
  const states = statesFor({
    skills: ["a", "b", "c", "d"],
    userOverrides: { a: "on", b: "name-only", c: "user-invocable-only", d: "off" },
    projects: [project()],
    postures: {},
  });

  expect(states).toEqual({ a: "on", b: "name-only", c: "user-invocable-only", d: "off" });
});

test("a project-local 'on' overrides a user-level 'off'", () => {
  const states = statesFor({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [project({ local: { x: "on" } })],
    postures: {},
  });

  expect(states.x).toBe("on");
});

test("precedence is local over project over user", () => {
  const states = statesFor({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [project({ project: { x: "name-only" }, local: { x: "on" } })],
    postures: {},
  });

  expect(states.x).toBe("on");

  const withoutLocal = statesFor({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [project({ project: { x: "name-only" } })],
    postures: {},
  });

  expect(withoutLocal.x).toBe("name-only");
});

test("a defining project layer replaces the user object wholesale, dropping unrelated user offs", () => {
  const states = statesFor({
    skills: ["enabled", "hidden"],
    userOverrides: { enabled: "off", hidden: "off" },
    projects: [project({ local: { enabled: "on" } })],
    postures: {},
  });

  expect(states.enabled).toBe("on");
  // `hidden` was "off" only at the user level; the wholesale-replacing local
  // object never restated it, so it falls back to the default instead of "off".
  expect(states.hidden).toBe("on");
});

test("opt-in posture defaults an un-overridden skill to off, always-on and absent default to on", () => {
  const states = statesFor({
    skills: ["optin", "alwayson", "unset"],
    userOverrides: null,
    projects: [project()],
    postures: { optin: "opt-in", alwayson: "always-on" },
  });

  expect(states).toEqual({ optin: "off", alwayson: "on", unset: "on" });
});

test("an explicit override beats the posture default", () => {
  const states = statesFor({
    skills: ["x"],
    userOverrides: { x: "on" },
    projects: [project()],
    postures: { x: "opt-in" },
  });

  expect(states.x).toBe("on");
});

test("applyToggle restates the whole user object so unrelated overrides survive", () => {
  const { fileWrites } = applyToggle(
    { userOverrides: { a: "off", b: "off" }, project: project() },
    "a",
    "on",
  );

  expect(fileWrites).toEqual([{ projectPath: "/p", skillOverrides: { a: "on", b: "off" } }]);
});

test("applyToggle seeds from the existing local object when the project already has one", () => {
  const { fileWrites } = applyToggle(
    {
      userOverrides: { a: "off" },
      project: project({ project: { a: "name-only" }, local: { a: "on", b: "off" } }),
    },
    "b",
    "on",
  );

  expect(fileWrites[0]?.skillOverrides).toEqual({ a: "on", b: "on" });
});

test("applyToggle seeds from the committed project layer when no local file exists", () => {
  const { fileWrites } = applyToggle(
    { userOverrides: { a: "off" }, project: project({ project: { a: "on", c: "name-only" } }) },
    "c",
    "off",
  );

  expect(fileWrites[0]?.skillOverrides).toEqual({ a: "on", c: "off" });
});

test("applyToggle writes only the toggled key when no layer defines overrides", () => {
  const { fileWrites } = applyToggle({ userOverrides: null, project: project() }, "x", "on");

  expect(fileWrites[0]?.skillOverrides).toEqual({ x: "on" });
});

test("applyToggle targets the project's own path", () => {
  const { fileWrites } = applyToggle(
    { userOverrides: null, project: { path: "/repos/frogcast", project: null, local: null } },
    "x",
    "on",
  );

  expect(fileWrites[0]?.projectPath).toBe("/repos/frogcast");
});

test("computes a state for every skill across every project", () => {
  const matrix = computeMatrix({
    skills: ["a", "b"],
    userOverrides: { a: "off" },
    projects: [
      { path: "/one", project: null, local: { a: "on" } },
      { path: "/two", project: null, local: null },
    ],
    postures: { b: "opt-in" },
  });

  expect(matrix).toEqual([
    { path: "/one", states: { a: "on", b: "off" } },
    { path: "/two", states: { a: "off", b: "off" } },
  ]);
});
