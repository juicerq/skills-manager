import {
  BoxRenderable,
  ScrollBoxRenderable,
  SelectRenderable,
  TextRenderable,
  createCliRenderer,
  type KeyEvent,
} from "@opentui/core";
import {
  computeMatrix,
  type EffectiveState,
  type ProjectMatrix,
} from "@/overrides-engine";
import {
  globalOverridesLocation,
  readProjectSettings,
  readUserOverrides,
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
  const [projects, skills] = await Promise.all([
    discoverProjects(defaultDiscoveryConfig()),
    listSkills(globalSkillLocation()),
  ]);

  const renderer = await createCliRenderer({ exitOnCtrlC: true });

  const root = new BoxRenderable(renderer, {
    id: "root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    padding: 1,
  });

  const header = new TextRenderable(renderer, { id: "header", fg: "#e5e7eb" });
  const projectsView = projectSelect(renderer, projects);
  const skillsView = skillList(renderer, skills);
  const detailView = new ScrollBoxRenderable(renderer, {
    id: "detail",
    flexGrow: 1,
    width: "100%",
  });

  root.add(header);
  root.add(projectsView);
  root.add(skillsView);
  root.add(detailView);
  renderer.root.add(root);

  let mode: Mode = "projects";
  let detailProject: Project | null = null;

  const render = (): void => {
    projectsView.visible = mode === "projects";
    skillsView.visible = mode === "skills";
    detailView.visible = mode === "detail";
    header.content = headerFor({ mode, projects, skills, detailProject });
  };

  const openDetail = async (project: Project): Promise<void> => {
    const [userOverrides, settings] = await Promise.all([
      readUserOverrides(globalOverridesLocation()),
      readProjectSettings(project.path),
    ]);

    const [matrix] = computeMatrix({
      skills: skills.map((skill) => skill.name),
      userOverrides,
      projects: [settings],
      postures: {},
    });

    fillDetail({ renderer, detailView, skills, matrix });

    detailProject = project;
    mode = "detail";
    render();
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
          void openDetail(project);
        }
      }
    }
  });

  renderer.start();
}

function headerFor(opts: {
  mode: Mode;
  projects: Project[];
  skills: Skill[];
  detailProject: Project | null;
}): string {
  if (opts.mode === "detail") {
    return `${opts.detailProject?.name ?? "project"}   —   esc: back · q: quit`;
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
  renderer: Renderer;
  detailView: ScrollBoxRenderable;
  skills: Skill[];
  matrix: ProjectMatrix | undefined;
}): void {
  for (const child of opts.detailView.getChildren()) {
    opts.detailView.remove(child.id);
  }

  for (const skill of opts.skills) {
    const state = STATE[opts.matrix?.states[skill.name] ?? "off"];

    const row = new BoxRenderable(opts.renderer, {
      id: `detail-${skill.name}`,
      flexDirection: "row",
      width: "100%",
    });

    row.add(
      new TextRenderable(opts.renderer, {
        id: `detail-name-${skill.name}`,
        content: skill.name,
        fg: "#e5e7eb",
        flexGrow: 1,
      }),
    );

    row.add(
      new TextRenderable(opts.renderer, {
        id: `detail-state-${skill.name}`,
        content: state.label,
        fg: state.fg,
      }),
    );

    opts.detailView.add(row);
  }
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
