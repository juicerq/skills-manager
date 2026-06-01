import {
  BoxRenderable,
  ScrollBoxRenderable,
  SelectRenderable,
  TextRenderable,
  createCliRenderer,
  type KeyEvent,
} from "@opentui/core";
import {
  applyPosture,
  applyToggle,
  computeMatrix,
  type EffectiveState,
  type Posture,
  type ProjectMatrix,
  type ProjectSettings,
  type SkillOverrides,
  undecidedSkills,
} from "@/overrides-engine";
import {
  globalOverridesLocation,
  readProjectSettings,
  readUserOverrides,
  writeProjectLocalOverrides,
  writeUserOverrides,
} from "@/overrides-engine-io";
import { defaultDiscoveryConfig, discoverProjects, type Project } from "@/project-discovery";
import { globalSkillLocation, listSkills, type Skill } from "@/skill-store";

type Renderer = Awaited<ReturnType<typeof createCliRenderer>>;
type Mode = "projects" | "skills" | "detail" | "posture";

const BADGE = {
  own: { label: "own", fg: "#7dd3fc" },
  external: { label: "external", fg: "#fbbf24" },
} as const;

const STATE: Record<EffectiveState, { label: string; fg: string }> = {
  on: { label: "on", fg: "#4ade80" },
  "name-only": { label: "name-only", fg: "#fbbf24" },
  "user-invocable-only": { label: "user-invocable-only", fg: "#a78bfa" },
  off: { label: "off", fg: "#6b7280" },
};

export async function runApp(): Promise<void> {
  let projects: Project[];
  let skills: Skill[];
  let userOverrides: SkillOverrides | null;
  try {
    [projects, skills, userOverrides] = await Promise.all([
      discoverProjects(defaultDiscoveryConfig()),
      listSkills(globalSkillLocation()),
      readUserOverrides(globalOverridesLocation()),
    ]);
  } catch (error) {
    // Discovery and the skills symlink run before the renderer exists, so a
    // failure here can only surface on stderr — never as a raw crash.
    process.stderr.write(`skills-manager failed to start: ${messageOf(error)}\n`);
    process.exitCode = 1;
    return;
  }

  const renderer = await createCliRenderer({ exitOnCtrlC: true });

  const root = new BoxRenderable(renderer, {
    id: "root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    padding: 1,
  });

  const skillNames = skills.map((skill) => skill.name);

  const header = new TextRenderable(renderer, { id: "header", fg: "#e5e7eb" });
  const projectsView = projectSelect(renderer, projects);
  const skillsView = skillList(renderer, skills);
  const detailView = new SelectRenderable(renderer, {
    id: "detail",
    flexGrow: 1,
    width: "100%",
    showDescription: true,
    options: [],
  });
  const postureView = new TextRenderable(renderer, { id: "posture", fg: "#e5e7eb", flexGrow: 1 });

  root.add(header);
  root.add(projectsView);
  root.add(skillsView);
  root.add(detailView);
  root.add(postureView);
  renderer.root.add(root);

  // A skill with no posture decision recorded at the user level is newly detected;
  // classify each before showing the rest of the tool, never silently auto-off.
  const postureQueue = undecidedSkills(userOverrides, skillNames);
  let mode: Mode = postureQueue.length > 0 ? "posture" : "projects";
  let detailProject: Project | null = null;
  let detailUserOverrides: SkillOverrides | null = null;
  let detailSettings: ProjectSettings | null = null;
  let detailMatrix: ProjectMatrix | undefined;
  let statusError: string | null = null;

  const render = (): void => {
    projectsView.visible = mode === "projects";
    skillsView.visible = mode === "skills";
    detailView.visible = mode === "detail";
    postureView.visible = mode === "posture";
    const pending = postureQueue[0];
    postureView.content = pending ? posturePromptFor(pending, postureQueue.length) : "";
    header.content = headerFor({ mode, projects, skills, detailProject, statusError });
    header.fg = statusError ? "#f87171" : "#e5e7eb";
  };

  // Async key actions touch the filesystem and can reject; surface the failure
  // in the header instead of dropping it on the floor with a bare `void`.
  const run = (action: () => Promise<void>): void => {
    statusError = null;
    render();
    action().catch((error: unknown) => {
      statusError = messageOf(error);
      render();
    });
  };

  const loadDetail = async (project: Project): Promise<void> => {
    const [userOverrides, settings] = await Promise.all([
      readUserOverrides(globalOverridesLocation()),
      readProjectSettings(project.path),
    ]);

    detailUserOverrides = userOverrides;
    detailSettings = settings;
    [detailMatrix] = computeMatrix({
      skills: skillNames,
      userOverrides,
      projects: [settings],
    });

    fillDetail({ detailView, skills, matrix: detailMatrix });
  };

  const openDetail = async (project: Project): Promise<void> => {
    await loadDetail(project);

    detailProject = project;
    mode = "detail";
    render();
  };

  const decidePosture = async (posture: Posture): Promise<void> => {
    const skill = postureQueue[0];
    if (!skill) {
      return;
    }

    const [write] = applyPosture(userOverrides, skill, posture).fileWrites;
    if (write) {
      await writeUserOverrides(globalOverridesLocation(), write);
      userOverrides = write.skillOverrides;
    }

    postureQueue.shift();
    if (postureQueue.length === 0) {
      mode = "projects";
    }

    render();
  };

  const toggleSelected = async (): Promise<void> => {
    if (!detailSettings || !detailProject) {
      return;
    }

    const skill = skills[detailView.getSelectedIndex()];
    if (!skill) {
      return;
    }

    const current = detailMatrix?.states[skill.name] ?? "off";
    const value: EffectiveState = current === "on" ? "off" : "on";

    const { fileWrites } = applyToggle(
      { userOverrides: detailUserOverrides, project: detailSettings },
      skill.name,
      value,
    );

    await Promise.all(fileWrites.map(writeProjectLocalOverrides));
    await loadDetail(detailProject);
  };

  render();

  renderer.keyInput.on("keypress", (key: KeyEvent) => {
    if (key.name === "q") {
      renderer.destroy();
      process.exit(0);
    }

    if (key.name === "escape") {
      if (mode === "detail") {
        mode = "projects";
        render();
        return;
      }

      renderer.destroy();
      process.exit(0);
    }

    if (mode === "posture") {
      if (key.name === "o") {
        run(() => decidePosture("opt-in"));
      }

      if (key.name === "a") {
        run(() => decidePosture("always-on"));
      }

      return;
    }

    if (key.name === "tab" && mode !== "detail") {
      mode = mode === "projects" ? "skills" : "projects";
      render();
      return;
    }

    if (mode === "projects") {
      if (key.name === "up" || key.name === "k") {
        projectsView.moveUp();
      }

      if (key.name === "down" || key.name === "j") {
        projectsView.moveDown();
      }

      if (key.name === "return") {
        const project = projects[projectsView.getSelectedIndex()];
        if (project) {
          run(() => openDetail(project));
        }
      }
    }

    if (mode === "detail") {
      if (key.name === "up" || key.name === "k") {
        detailView.moveUp();
      }

      if (key.name === "down" || key.name === "j") {
        detailView.moveDown();
      }

      if (key.name === "space" || key.name === "t") {
        run(toggleSelected);
      }
    }
  });

  renderer.start();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function headerFor(opts: {
  mode: Mode;
  projects: Project[];
  skills: Skill[];
  detailProject: Project | null;
  statusError: string | null;
}): string {
  if (opts.statusError) {
    return `⚠ ${opts.statusError}`;
  }

  if (opts.mode === "posture") {
    return "New skill   —   o: opt-in · a: always-on · q: quit";
  }

  if (opts.mode === "detail") {
    return `${opts.detailProject?.name ?? "project"}   —   space: toggle · esc: back · q: quit`;
  }

  if (opts.mode === "skills") {
    return `Skills (${opts.skills.length})   —   tab: projects · q: quit`;
  }

  return `Projects (${opts.projects.length})   —   enter: open · tab: skills · q: quit`;
}

function posturePromptFor(skill: string, remaining: number): string {
  return [
    `New skill detected: ${skill}`,
    "",
    "How should it default across your projects?",
    "  o   opt-in     — hidden everywhere until you enable it per project",
    "  a   always-on  — visible in every project",
    "",
    remaining > 1 ? `${remaining - 1} more to classify` : "last one",
  ].join("\n");
}

function projectSelect(renderer: Renderer, projects: Project[]): SelectRenderable {
  return new SelectRenderable(renderer, {
    id: "projects",
    flexGrow: 1,
    width: "100%",
    showDescription: true,
    options: projects.map((project) => ({ name: project.name, description: project.path })),
  });
}

function fillDetail(opts: {
  detailView: SelectRenderable;
  skills: Skill[];
  matrix: ProjectMatrix | undefined;
}): void {
  const selected = opts.detailView.getSelectedIndex();

  opts.detailView.options = opts.skills.map((skill) => ({
    name: skill.name,
    description: STATE[opts.matrix?.states[skill.name] ?? "off"].label,
  }));

  opts.detailView.setSelectedIndex(selected);
}

function skillList(renderer: Renderer, skills: Skill[]): ScrollBoxRenderable {
  const list = new ScrollBoxRenderable(renderer, { id: "skills", flexGrow: 1, width: "100%" });

  for (const skill of skills) {
    const badge = BADGE[skill.origin];

    const row = new BoxRenderable(renderer, {
      id: `skill-${skill.name}`,
      flexDirection: "row",
      width: "100%",
    });

    row.add(
      new TextRenderable(renderer, {
        id: `skill-name-${skill.name}`,
        content: skill.name,
        fg: "#e5e7eb",
        flexGrow: 1,
      }),
    );

    row.add(
      new TextRenderable(renderer, {
        id: `skill-badge-${skill.name}`,
        content: badge.label,
        fg: badge.fg,
      }),
    );

    list.add(row);
  }

  return list;
}
