import {
  BoxRenderable,
  ScrollBoxRenderable,
  SelectRenderable,
  TextRenderable,
  createCliRenderer,
  type KeyEvent,
} from "@opentui/core";
import {
  applyToggle,
  computeMatrix,
  type EffectiveState,
  type ProjectMatrix,
  type ProjectSettings,
  type SkillOverrides,
} from "@/overrides-engine";
import {
  globalOverridesLocation,
  readProjectSettings,
  readUserOverrides,
  writeProjectLocalOverrides,
} from "@/overrides-engine-io";
import { defaultDiscoveryConfig, discoverProjects, type Project } from "@/project-discovery";
import { globalSkillLocation, listSkills, type Skill } from "@/skill-store";

type Renderer = Awaited<ReturnType<typeof createCliRenderer>>;
type Mode = "projects" | "skills" | "detail";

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
  try {
    [projects, skills] = await Promise.all([
      discoverProjects(defaultDiscoveryConfig()),
      listSkills(globalSkillLocation()),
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

  root.add(header);
  root.add(projectsView);
  root.add(skillsView);
  root.add(detailView);
  renderer.root.add(root);

  let mode: Mode = "projects";
  let detailProject: Project | null = null;
  let detailUserOverrides: SkillOverrides | null = null;
  let detailSettings: ProjectSettings | null = null;
  let detailMatrix: ProjectMatrix | undefined;
  let statusError: string | null = null;

  const render = (): void => {
    projectsView.visible = mode === "projects";
    skillsView.visible = mode === "skills";
    detailView.visible = mode === "detail";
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
      postures: {},
    });

    fillDetail({ detailView, skills, matrix: detailMatrix });
  };

  const openDetail = async (project: Project): Promise<void> => {
    await loadDetail(project);

    detailProject = project;
    mode = "detail";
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

  if (opts.mode === "detail") {
    return `${opts.detailProject?.name ?? "project"}   —   space: toggle · esc: back · q: quit`;
  }

  if (opts.mode === "skills") {
    return `Skills (${opts.skills.length})   —   tab: projects · q: quit`;
  }

  return `Projects (${opts.projects.length})   —   enter: open · tab: skills · q: quit`;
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
