import { expect, test } from "bun:test";
import {
  applyPosture,
  applyToggle,
  computeMatrix,
  derivePosture,
  type EffectiveState,
  type ProjectSettings,
  undecidedSkills,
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
  });

  expect(states).toEqual({ a: "on", b: "name-only", c: "user-invocable-only", d: "off" });
});

test("a project-local 'on' overrides a user-level 'off'", () => {
  const states = statesFor({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [project({ local: { x: "on" } })],
  });

  expect(states.x).toBe("on");
});

test("precedence is local over project over user", () => {
  const states = statesFor({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [project({ project: { x: "name-only" }, local: { x: "on" } })],
  });

  expect(states.x).toBe("on");

  const withoutLocal = statesFor({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [project({ project: { x: "name-only" } })],
  });

  expect(withoutLocal.x).toBe("name-only");
});

test("a project layer overrides only its own keys; unrelated user offs survive per-key", () => {
  const states = statesFor({
    skills: ["enabled", "hidden"],
    userOverrides: { enabled: "off", hidden: "off" },
    projects: [project({ local: { enabled: "on" } })],
  });

  expect(states.enabled).toBe("on");
  // `hidden` was "off" only at the user level; the cascade merges per-key
  // (verified in slice 05), so the local layer not restating it falls through
  // to the user's "off" rather than dropping it.
  expect(states.hidden).toBe("off");
});

test("an unclassified skill (absent at the user level) is hidden everywhere by default", () => {
  const states = statesFor({
    skills: ["optin", "alwayson", "newish"],
    // The user-level value records the posture: "off" = opt-in, "on" = always-on.
    userOverrides: { optin: "off", alwayson: "on" },
    projects: [project()],
  });

  expect(states).toEqual({ optin: "off", alwayson: "on", newish: "off" });
});

test("an opt-in skill is hidden until a project toggles it on", () => {
  const matrix = computeMatrix({
    skills: ["x"],
    userOverrides: { x: "off" },
    projects: [
      { path: "/enabled", project: null, local: { x: "on" } },
      { path: "/untouched", project: null, local: null },
    ],
  });

  expect(matrix).toEqual([
    { path: "/enabled", states: { x: "on" } },
    { path: "/untouched", states: { x: "off" } },
  ]);
});

test("undecidedSkills are exactly the skills with no user-level entry", () => {
  expect(undecidedSkills({ a: "off", b: "on" }, ["a", "b", "c", "d"])).toEqual(["c", "d"]);
  expect(undecidedSkills(null, ["a", "b"])).toEqual(["a", "b"]);
  expect(undecidedSkills({ a: "off" }, ["a"])).toEqual([]);
});

test("derivePosture reads the recorded posture from the user-level value", () => {
  const overrides = { optin: "off", alwayson: "on" } as const;

  expect(derivePosture(overrides, "optin")).toBe("opt-in");
  expect(derivePosture(overrides, "alwayson")).toBe("always-on");
  expect(derivePosture(overrides, "unknown")).toBeNull();
  expect(derivePosture(null, "anything")).toBeNull();
});

test("applyPosture records opt-in as 'off' at the user level", () => {
  const { fileWrites } = applyPosture(null, "new", "opt-in");

  expect(fileWrites).toEqual([{ skillOverrides: { new: "off" } }]);
});

test("applyPosture records always-on as 'on' at the user level", () => {
  const { fileWrites } = applyPosture(null, "new", "always-on");

  expect(fileWrites).toEqual([{ skillOverrides: { new: "on" } }]);
});

test("applyPosture restates the whole user object so other decisions survive", () => {
  const { fileWrites } = applyPosture({ a: "off", b: "on" }, "c", "always-on");

  expect(fileWrites[0]?.skillOverrides).toEqual({ a: "off", b: "on", c: "on" });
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
  });

  expect(matrix).toEqual([
    { path: "/one", states: { a: "on", b: "off" } },
    { path: "/two", states: { a: "off", b: "off" } },
  ]);
});
