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
