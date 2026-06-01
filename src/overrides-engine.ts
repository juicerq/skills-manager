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
  postures: Record<string, Posture>;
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

export function applyToggle(
  inputs: ToggleInputs,
  skill: string,
  value: EffectiveState,
): ToggleResult {
  // skillOverrides is replaced wholesale across the cascade, so the project's
  // local file must restate every override that should survive — never a delta.
  // Seed from whichever layer currently defines the effective object so the
  // toggle keeps all of the user's other overrides instead of dropping them.
  const base = inputs.project.local ?? inputs.project.project ?? inputs.userOverrides ?? {};
  const skillOverrides: SkillOverrides = { ...base, [skill]: value };

  return {
    fileWrites: [{ projectPath: inputs.project.path, skillOverrides }],
  };
}

export function computeMatrix(inputs: MatrixInputs): ProjectMatrix[] {
  return inputs.projects.map((project) => ({
    path: project.path,
    states: Object.fromEntries(
      inputs.skills.map((skill) => [
        skill,
        resolveState({
          skill,
          project,
          userOverrides: inputs.userOverrides,
          posture: inputs.postures[skill],
        }),
      ]),
    ),
  }));
}

function resolveState(opts: {
  skill: string;
  project: ProjectSettings;
  userOverrides: SkillOverrides | null;
  posture: Posture | undefined;
}): EffectiveState {
  // skillOverrides is replaced wholesale across the settings cascade (precedence
  // local > project > user), so the highest layer that defines the object wins
  // entirely rather than merging per-skill. Verifying this empirically is slice 05.
  const effective = opts.project.local ?? opts.project.project ?? opts.userOverrides;
  const explicit = effective?.[opts.skill];
  if (explicit) {
    return explicit;
  }

  return defaultState(opts.posture);
}

function defaultState(posture: Posture | undefined): EffectiveState {
  if (posture === "opt-in") {
    return "off";
  }

  return "on";
}
