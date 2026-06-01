import { type } from "arktype";

export const OverrideValueSchema = type.enumerated("on", "name-only", "user-invocable-only", "off");

export type EffectiveState = typeof OverrideValueSchema.infer;

export type SkillOverrides = Record<string, EffectiveState>;

export type Posture = "opt-in" | "always-on";

export type ProjectSettings = {
  path: string;
  project: SkillOverrides | null;
  local: SkillOverrides | null;
};

export type MatrixInputs = {
  skills: string[];
  userOverrides: SkillOverrides | null;
  projects: ProjectSettings[];
};

export type ProjectMatrix = {
  path: string;
  states: Record<string, EffectiveState>;
};

export type ToggleInputs = {
  userOverrides: SkillOverrides | null;
  project: ProjectSettings;
};

export type LocalOverridesWrite = {
  projectPath: string;
  skillOverrides: SkillOverrides;
};

export type ToggleResult = {
  fileWrites: LocalOverridesWrite[];
};

export type UserOverridesWrite = {
  skillOverrides: SkillOverrides;
};

export type PostureResult = {
  fileWrites: UserOverridesWrite[];
};

export function applyToggle(
  inputs: ToggleInputs,
  skill: string,
  value: EffectiveState,
): ToggleResult {
  // skillOverrides merges per-key across the cascade (verified in slice 05), so
  // un-restated keys survive via fall-through to lower layers. Seeding the local
  // file from whichever layer currently defines it and adding the toggled key
  // therefore keeps every other override intact — and writing the fuller object
  // stays safe, since restating a key with its fall-through value is a no-op.
  const base = inputs.project.local ?? inputs.project.project ?? inputs.userOverrides ?? {};
  const skillOverrides: SkillOverrides = { ...base, [skill]: value };

  return {
    fileWrites: [{ projectPath: inputs.project.path, skillOverrides }],
  };
}

export function applyPosture(
  userOverrides: SkillOverrides | null,
  skill: string,
  posture: Posture,
): PostureResult {
  // The user-level override value records the posture decision (the source of
  // truth): opt-in persists "off" (hidden until a project enables it), always-on
  // persists "on" (visible everywhere). Restating the whole object keeps the
  // wholesale-merge safeguard and stops the skill reading as undecided.
  const value: EffectiveState = posture === "opt-in" ? "off" : "on";
  const skillOverrides: SkillOverrides = { ...(userOverrides ?? {}), [skill]: value };

  return {
    fileWrites: [{ skillOverrides }],
  };
}

// A skill's user-level override value encodes its recorded posture:
//   "off"   -> opt-in     (hidden by default; enabled per project)
//   "on"    -> always-on  (visible everywhere)
//   absent  -> undecided  (a newly-detected skill, not yet classified)
export function derivePosture(userOverrides: SkillOverrides | null, skill: string): Posture | null {
  const value = userOverrides?.[skill];
  if (value === undefined) {
    return null;
  }

  return value === "off" ? "opt-in" : "always-on";
}

export function undecidedSkills(userOverrides: SkillOverrides | null, skills: string[]): string[] {
  return skills.filter((skill) => userOverrides?.[skill] === undefined);
}

export function computeMatrix(inputs: MatrixInputs): ProjectMatrix[] {
  return inputs.projects.map((project) => ({
    path: project.path,
    states: Object.fromEntries(
      inputs.skills.map((skill) => [
        skill,
        resolveState({ skill, project, userOverrides: inputs.userOverrides }),
      ]),
    ),
  }));
}

function resolveState(opts: {
  skill: string;
  project: ProjectSettings;
  userOverrides: SkillOverrides | null;
}): EffectiveState {
  // skillOverrides merges per-key across the settings cascade (precedence
  // local > project > user): for a given skill, the highest layer that defines
  // that key wins, and a key absent from a higher layer falls through to a lower
  // one instead of being dropped. Verified empirically in slice 05. A skill no
  // layer mentions is unclassified, so opt-in-by-default hides it everywhere.
  return (
    opts.project.local?.[opts.skill] ??
    opts.project.project?.[opts.skill] ??
    opts.userOverrides?.[opts.skill] ??
    "off"
  );
}
