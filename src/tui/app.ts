import {
  BoxRenderable,
  InputRenderable,
  type InputKeyBinding,
  SelectRenderable,
  StyledText,
  type TextChunk,
  TextareaRenderable,
  TextRenderable,
  bold,
  createCliRenderer,
  fg,
  type KeyEvent,
} from "@opentui/core";
import { type ParsedSkill, renderFrontmatter, serializeSkillMd } from "@/frontmatter";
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
import {
  type DiscoveryConfig,
  defaultDiscoveryConfig,
  discoverProjects,
  type Project,
} from "@/project-discovery";
import {
  createSkill,
  globalSkillLocation,
  listSkills,
  readSkillContent,
  type Skill,
  writeSkillContent,
} from "@/skill-store";
import { defaultConfigPath, readConfig, type ToolConfig, writeConfig } from "@/config";
import {
  deduplicate,
  detach,
  type DiffLine,
  diffFinding,
  discard,
  type Finding,
  promote,
  reconcileProject,
} from "@/reconciler";

type Renderer = Awaited<ReturnType<typeof createCliRenderer>>;
type Mode =
  | "projects"
  | "skills"
  | "detail"
  | "posture"
  | "edit"
  | "create"
  | "reconcile"
  | "diff";

// The skills view is a token ledger sorted by what context actually costs. A row's
// permanent cost is the always-paid description weight times the projects that keep
// the skill visible — body+references are paid only on invocation, so they never
// enter it.
type LedgerSort = "perm" | "body" | "proj" | "name";

type LedgerRow = { skill: Skill; activeProjects: number; permanent: number };

type ProjectCost = { permanent: number; active: number };

// Palette lifted verbatim from the jubby renderer theme — a CRT phosphor look:
// pure-black ground, a single emerald accent, warm-grey text, salmon for errors.
const C = {
  bg: "#000000",
  surface1: "#0a0a0a",
  surface2: "#121212",
  surface3: "#1a1a1a",
  border: "#222222",
  borderStrong: "#333333",
  fg: "#e5e2e1",
  muted: "#988e90",
  dim: "#4c4546",
  accent: "#10b981",
  accentFg: "#000000",
  accentDim: "#064e3b",
  accentSoft: "#6ee7b7",
  error: "#ffb4ab",
  errorBg: "#93000a",
} as const;

// State carries a filled/partial/empty glyph so the effective posture is legible
// at a glance even though Select descriptions render as flat (unstyled) strings.
const STATE: Record<EffectiveState, { label: string; fg: string }> = {
  on: { label: "● on", fg: C.accent },
  "name-only": { label: "◐ name-only", fg: C.muted },
  "user-invocable-only": { label: "◑ user-invocable-only", fg: C.accentSoft },
  off: { label: "○ off", fg: C.dim },
};

// opentui binds undo/redo to Ctrl+-/Ctrl+. by default; remap to the conventional
// Ctrl+Z / Ctrl+Shift+Z. Merged on top of the default Textarea bindings, so the
// originals keep working too.
const UNDO_REDO: InputKeyBinding[] = [
  { name: "z", ctrl: true, action: "undo" },
  { name: "z", ctrl: true, shift: true, action: "redo" },
];

const CLASSIFICATION: Record<Finding["classification"], string> = {
  identical: "≡ identical — d: deduplicate",
  divergent: "≠ divergent — enter: diff & resolve",
  "project-native": "□ project-native — left alone",
};

export async function runApp(): Promise<void> {
  const configPath = defaultConfigPath();

  let projects: Project[];
  let skills: Skill[];
  let userOverrides: SkillOverrides | null;
  let toolConfig: ToolConfig;
  try {
    toolConfig = await readConfig(configPath);
    [projects, skills, userOverrides] = await Promise.all([
      discoverProjects(discoveryConfigFrom(toolConfig)),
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

  // Kitty keyboard disambiguation is what lets the editor's Input/Textarea see
  // Ctrl+←/→ (word jumps), Ctrl+W (delete word), Ctrl+A/E (line ends) and friends
  // as distinct from their unmodified keys — opentui binds those actions by
  // default, but a plain terminal (tmux here) folds the modifier away without it.
  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
    useKittyKeyboard: { disambiguate: true, alternateKeys: true },
  });
  renderer.setBackgroundColor(C.bg);

  const root = new BoxRenderable(renderer, {
    id: "root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    backgroundColor: C.bg,
    padding: 1,
  });

  let skillNames = skills.map((skill) => skill.name);

  // The top chrome: a faintly raised bar with the brand on the left and a live
  // breadcrumb on the right, separated by space-between.
  const topBar = new BoxRenderable(renderer, {
    id: "topbar",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    width: "100%",
    height: 1,
    backgroundColor: C.surface1,
    paddingLeft: 1,
    paddingRight: 1,
    marginBottom: 1,
  });
  const brand = new TextRenderable(renderer, {
    id: "brand",
    content: new StyledText([
      bold(fg(C.accent)("SKILLS")),
      fg(C.dim)("·"),
      fg(C.muted)("MANAGER"),
      fg(C.accent)("_"),
    ]),
  });
  const breadcrumb = new TextRenderable(renderer, { id: "breadcrumb", content: "" });
  topBar.add(brand);
  topBar.add(breadcrumb);

  // Every view lives inside one titled panel; only the active one is visible, so
  // the emerald frame and its uppercase title read as a single stable chrome.
  const panel = new BoxRenderable(renderer, {
    id: "panel",
    flexDirection: "column",
    width: "100%",
    flexGrow: 1,
    border: true,
    borderStyle: "single",
    borderColor: C.accent,
    backgroundColor: C.bg,
    title: " PROJECTS ",
    titleAlignment: "left",
    paddingLeft: 1,
    paddingRight: 1,
  });

  const footer = new TextRenderable(renderer, { id: "footer", content: "", marginTop: 1 });

  const listStyle = {
    width: "100%",
    flexGrow: 1,
    showDescription: true,
    showScrollIndicator: true,
    itemSpacing: 1,
    backgroundColor: C.bg,
    focusedBackgroundColor: C.bg,
    textColor: C.fg,
    descriptionColor: C.muted,
    selectedBackgroundColor: C.accent,
    selectedTextColor: C.accentFg,
    selectedDescriptionColor: C.accentDim,
  } as const;

  const projectsView = projectSelect(renderer, listStyle);
  const skillsView = new SelectRenderable(renderer, { id: "skills", options: [], ...listStyle });
  // The skills view stacks a totals HUD over the list: the headline number is the
  // context you pay for in every invocation regardless of whether a skill is used.
  const ledgerHud = new TextRenderable(renderer, { id: "ledger-hud", flexShrink: 0, marginBottom: 1 });
  const skillsLedger = new BoxRenderable(renderer, {
    id: "skills-ledger",
    flexDirection: "column",
    width: "100%",
    flexGrow: 1,
  });
  skillsLedger.add(ledgerHud);
  skillsLedger.add(skillsView);
  const detailView = new SelectRenderable(renderer, { id: "detail", options: [], ...listStyle });
  // Detail mirrors the skills ledger: a per-project totals HUD stacked over the
  // skill list, showing the context this one project always pays for.
  const detailHud = new TextRenderable(renderer, { id: "detail-hud", flexShrink: 0, marginBottom: 1 });
  const detailLedger = new BoxRenderable(renderer, {
    id: "detail-ledger",
    flexDirection: "column",
    width: "100%",
    flexGrow: 1,
  });
  detailLedger.add(detailHud);
  detailLedger.add(detailView);
  const postureView = new TextRenderable(renderer, { id: "posture", fg: C.fg, flexGrow: 1 });
  const reconcileView = new SelectRenderable(renderer, { id: "reconcile", options: [], ...listStyle });
  const diffView = new TextRenderable(renderer, { id: "diff", fg: C.fg, flexGrow: 1 });

  const editName = editInput(renderer, "edit-name");
  const editDescription = editInput(renderer, "edit-description");
  const editBody = new TextareaRenderable(renderer, {
    id: "edit-body",
    width: "100%",
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 3,
    wrapMode: "word",
    backgroundColor: C.surface2,
    focusedBackgroundColor: C.surface3,
    textColor: C.fg,
    cursorColor: C.accent,
    keyBindings: UNDO_REDO,
  });
  const editFields = [editName, editDescription, editBody];
  const editView = editForm(renderer, { editName, editDescription, editBody });

  const createName = editInput(renderer, "create-name");
  const createDescription = editInput(renderer, "create-description");
  const createPosture = new SelectRenderable(renderer, {
    id: "create-posture",
    width: "100%",
    height: 5,
    flexShrink: 0,
    showDescription: true,
    itemSpacing: 1,
    backgroundColor: C.bg,
    focusedBackgroundColor: C.bg,
    textColor: C.fg,
    descriptionColor: C.muted,
    selectedBackgroundColor: C.accent,
    selectedTextColor: C.accentFg,
    selectedDescriptionColor: C.accentDim,
    options: [
      { name: "opt-in", description: "hidden everywhere until you enable it per project" },
      { name: "always-on", description: "visible in every project" },
    ],
  });
  // The posture select is the last field, so its index is where the form-level
  // arrow keys steer the choice instead of cycling text inputs.
  const createFields = [createName, createDescription, createPosture];
  const createPostureIndex = createFields.length - 1;
  const createView = createForm(renderer, { createName, createDescription, createPosture });

  panel.add(projectsView);
  panel.add(skillsLedger);
  panel.add(detailLedger);
  panel.add(postureView);
  panel.add(reconcileView);
  panel.add(diffView);
  panel.add(editView);
  panel.add(createView);

  root.add(topBar);
  root.add(panel);
  root.add(footer);
  renderer.root.add(root);

  // A skill with no posture decision recorded at the user level is newly detected;
  // classify each before showing the rest of the tool, never silently auto-off.
  const postureQueue = undecidedSkills(userOverrides, skillNames);
  let mode: Mode = postureQueue.length > 0 ? "posture" : "projects";
  let detailProject: Project | null = null;
  let detailUserOverrides: SkillOverrides | null = null;
  let detailSettings: ProjectSettings | null = null;
  let detailMatrix: ProjectMatrix | undefined;
  // Where Skills mode was entered from via the bridge, so escape lands back on
  // that project instead of stranding the user (null = entered as a top-level mode).
  let bridgedReturn: Project | null = null;
  let statusError: string | null = null;
  // A transient amber hint shown in the breadcrumb (e.g. the discard confirmation).
  // Cleared on the next keypress so it never lingers past the moment it warns about.
  let editNotice: string | null = null;
  // The skill currently open in the editor, with its content as read from disk
  // (kept to diff against on save and to preserve unedited frontmatter bytes).
  let editing: { skill: Skill; parsed: ParsedSkill } | null = null;
  let editFocus = 0;
  let createFocus = 0;
  // The reconciliation findings for the project open in detail, and the divergent
  // one whose diff is currently on screen (so a resolution keystroke knows its target).
  let findings: Finding[] = [];
  let currentFinding: Finding | null = null;
  // ledgerBase holds the per-skill metrics read once on entry; ledgerRows is the
  // sorted projection currently on screen. Skills-mode keys index back into
  // ledgerRows, so it is the source of truth for which skill is selected.
  let ledgerBase: LedgerRow[] = [];
  let ledgerRows: LedgerRow[] = [];
  let ledgerSort: LedgerSort = "perm";
  // Per-project permanent cost, keyed by project path: the always-loaded
  // description weight of every skill whose effective state is `on` there.
  let projectCosts = new Map<string, ProjectCost>();

  const render = (): void => {
    projectsView.visible = mode === "projects";
    skillsLedger.visible = mode === "skills";
    detailLedger.visible = mode === "detail";
    postureView.visible = mode === "posture";
    reconcileView.visible = mode === "reconcile";
    diffView.visible = mode === "diff";
    editView.visible = mode === "edit";
    createView.visible = mode === "create";
    const pending = postureQueue[0];
    postureView.content = pending ? posturePromptFor(pending, postureQueue.length) : new StyledText([]);

    const chrome = chromeFor({
      mode,
      projects,
      skills,
      detailProject,
      bridgedReturn,
      editingName: editing?.skill.name ?? null,
    });
    panel.title = chrome.title;
    panel.borderColor = statusError ? C.error : C.accent;
    breadcrumb.content = statusError
      ? new StyledText([fg(C.error)("⚠ "), fg(C.error)(statusError)])
      : editNotice
        ? new StyledText([fg(C.accentSoft)(editNotice)])
        : chrome.breadcrumb;
    footer.content = keybar(chrome.keys);
  };

  // Async key actions touch the filesystem and can reject; surface the failure
  // in the breadcrumb instead of dropping it on the floor with a bare `void`.
  const run = (action: () => Promise<void>): void => {
    statusError = null;
    render();
    action().catch((error: unknown) => {
      statusError = messageOf(error);
      render();
    });
  };

  // Re-read the library and keep skillNames (the matrix's skill axis) in lockstep,
  // so a freshly created or renamed skill participates in the matrix immediately.
  const reloadSkills = async (): Promise<void> => {
    skills = await listSkills(globalSkillLocation());
    skillNames = skills.map((skill) => skill.name);
  };

  // Cost per project is the same matrix the skills ledger reads, summed row-wise
  // instead of column-wise. Recomputed from disk on every entry so a toggle made
  // in detail is reflected the moment the projects list comes back.
  const loadProjectCosts = async (): Promise<void> => {
    const [overrides, settings] = await Promise.all([
      readUserOverrides(globalOverridesLocation()),
      Promise.all(projects.map((project) => readProjectSettings(project.path))),
    ]);

    const matrix = computeMatrix({ skills: skillNames, userOverrides: overrides, projects: settings });
    const descByName = new Map(skills.map((skill) => [skill.name, skill.tokens.description]));

    projectCosts = new Map(
      matrix.map((entry) => {
        let permanent = 0;
        let active = 0;
        for (const [skill, state] of Object.entries(entry.states)) {
          if (state === "on") {
            permanent += descByName.get(skill) ?? 0;
            active += 1;
          }
        }

        return [entry.path, { permanent, active }];
      }),
    );
  };

  const enterProjects = async (): Promise<void> => {
    await loadProjectCosts();
    fillProjects(projectsView, projects, projectCosts);

    mode = "projects";
    render();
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

    detailHud.content = detailHudContent({ skills, matrix: detailMatrix });
    fillDetail({ detailView, skills, matrix: detailMatrix });
  };

  const openDetail = async (project: Project): Promise<void> => {
    await loadDetail(project);

    detailProject = project;
    mode = "detail";
    render();
  };

  // The reverse "who uses X" list is the matrix read column-wise, recomputed from
  // real settings on every entry so it never drifts from a toggle made elsewhere.
  // Re-project ledgerBase into the on-screen order for the active sort. Sorting
  // never re-reads disk — it reshuffles what entry already computed — so it stays
  // instant and the HUD totals (sort-independent) survive untouched.
  const sortLedger = (): void => {
    ledgerRows = [...ledgerBase].sort(LEDGER_COMPARATORS[ledgerSort]);
    fillLedger({ skillsView, rows: ledgerRows, totalProjects: projects.length });
  };

  const enterSkills = async (focus: string | null): Promise<void> => {
    const [userOverrides, settings] = await Promise.all([
      readUserOverrides(globalOverridesLocation()),
      Promise.all(projects.map((project) => readProjectSettings(project.path))),
    ]);

    const matrix = computeMatrix({ skills: skillNames, userOverrides, projects: settings });
    const usedIn = reverseUsage(matrix, projects);

    ledgerBase = skills.map((skill) => {
      const activeProjects = usedIn[skill.name]?.length ?? 0;

      return { skill, activeProjects, permanent: skill.tokens.description * activeProjects };
    });
    ledgerHud.content = ledgerHudContent({ rows: ledgerBase, sort: ledgerSort });

    sortLedger();

    if (focus) {
      const index = ledgerRows.findIndex((row) => row.skill.name === focus);
      if (index >= 0) {
        skillsView.setSelectedIndex(index);
      }
    }

    mode = "skills";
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

  const focusEditField = (index: number): void => {
    editFields[editFocus]?.blur();
    editFocus = index;
    editFields[editFocus]?.focus();
  };

  // Paragraph-wise vertical motion for the body: jump to the next/previous blank
  // line so Ctrl+↑/↓ skips a whole block at a time. opentui ships no paragraph
  // action, so we drive the cursor by hand off the buffer's own line list.
  const moveBodyByParagraph = (direction: 1 | -1): void => {
    if (editFields[editFocus] !== editBody) {
      return;
    }

    const lines = editBody.plainText.split("\n");
    const { row } = editBody.logicalCursor;
    const isBlank = (i: number): boolean => (lines[i]?.trim() ?? "") === "";

    let target = direction === 1 ? lines.length - 1 : 0;
    for (let i = row + direction; i >= 0 && i < lines.length; i += direction) {
      if (isBlank(i)) {
        target = i;
        break;
      }
    }

    editBody.setCursor(target, 0);
  };

  const enterEdit = async (skill: Skill): Promise<void> => {
    const parsed = await readSkillContent(skill.path);

    editing = { skill, parsed };
    editName.value = parsed.frontmatter.name;
    editDescription.value = parsed.frontmatter.description;
    editBody.setText(parsed.body);

    mode = "edit";
    editFocus = 0;
    focusEditField(0);
    // Setting `.value` (and focusing) parks the cursor at the end, which scrolls a
    // long field so only its tail shows; rewind each to offset 0 after focus so
    // editing opens at the start of the text.
    editName.cursorOffset = 0;
    editDescription.cursorOffset = 0;
    editBody.cursorOffset = 0;
    render();
  };

  const closeEdit = (): void => {
    editFields[editFocus]?.blur();
    editing = null;
  };

  // Has the open skill drifted from what was read off disk? Drives the Esc guard
  // so a stray escape never silently throws away a long body edit.
  const isEditDirty = (): boolean => {
    if (!editing) {
      return false;
    }

    return (
      editName.value !== editing.parsed.frontmatter.name ||
      editDescription.value !== editing.parsed.frontmatter.description ||
      editBody.plainText !== editing.parsed.body
    );
  };

  const saveEdit = async (): Promise<void> => {
    if (!editing) {
      return;
    }

    const frontmatter = { name: editName.value, description: editDescription.value };
    const body = editBody.plainText;
    // A body-only edit reuses the original frontmatter bytes verbatim; a metadata
    // edit re-renders canonical YAML so the user never hand-writes it.
    const changed =
      frontmatter.name !== editing.parsed.frontmatter.name ||
      frontmatter.description !== editing.parsed.frontmatter.description;
    const raw = changed ? renderFrontmatter(frontmatter) : editing.parsed.raw;

    await writeSkillContent({
      skillPath: editing.skill.path,
      content: serializeSkillMd({ raw, body }),
    });

    // Re-read the library so the refreshed description and token metrics show.
    await reloadSkills();
    const focus = editing.skill.name;
    closeEdit();
    await enterSkills(focus);
  };

  const focusCreateField = (index: number): void => {
    createFields[createFocus]?.blur();
    createFocus = index;
    createFields[createFocus]?.focus();
  };

  const enterCreate = (): void => {
    createName.value = "";
    createDescription.value = "";
    createPosture.setSelectedIndex(0);

    mode = "create";
    createFocus = 0;
    focusCreateField(0);
    render();
  };

  const closeCreate = (): void => {
    createFields[createFocus]?.blur();
  };

  const confirmCreate = async (): Promise<void> => {
    const posture: Posture = createPosture.getSelectedIndex() === 0 ? "opt-in" : "always-on";
    const skill = await createSkill({
      location: globalSkillLocation(),
      frontmatter: { name: createName.value.trim(), description: createDescription.value.trim() },
    });

    // Record the posture at creation so the skill is classified from the start
    // (reuses slice 06) and never resurfaces in the undecided posture prompt.
    const [write] = applyPosture(userOverrides, skill.name, posture).fileWrites;
    if (write) {
      await writeUserOverrides(globalOverridesLocation(), write);
      userOverrides = write.skillOverrides;
    }

    await reloadSkills();
    closeCreate();
    // Hand straight off to the slice 09 editor so the author starts on the body.
    await enterEdit(skill);
  };

  // Pins/hides live in the tool config; after each change re-derive the list from
  // disk so what shows always reflects the saved config (no in-memory drift).
  const reloadProjects = async (): Promise<void> => {
    toolConfig = await readConfig(configPath);
    projects = await discoverProjects(discoveryConfigFrom(toolConfig));
    await loadProjectCosts();
    fillProjects(projectsView, projects, projectCosts);
  };

  const togglePin = async (): Promise<void> => {
    const project = projects[projectsView.getSelectedIndex()];
    if (!project) {
      return;
    }

    const pins = toolConfig.pins.includes(project.path)
      ? toolConfig.pins.filter((path) => path !== project.path)
      : [...toolConfig.pins, project.path];

    await writeConfig(configPath, { ...toolConfig, pins });
    await reloadProjects();
    render();
  };

  const hideSelected = async (): Promise<void> => {
    const project = projects[projectsView.getSelectedIndex()];
    if (!project) {
      return;
    }

    await writeConfig(configPath, { ...toolConfig, hides: [...toolConfig.hides, project.path] });
    await reloadProjects();
    render();
  };

  const enterReconcile = async (project: Project): Promise<void> => {
    findings = await reconcileProject({ global: globalSkillLocation(), projectPath: project.path });
    fillReconcile(reconcileView, findings);

    mode = "reconcile";
    render();
  };

  const dedupSelected = async (): Promise<void> => {
    const finding = findings[reconcileView.getSelectedIndex()];
    if (!finding || finding.classification !== "identical" || !detailProject) {
      return;
    }

    await deduplicate(finding);
    await enterReconcile(detailProject);
  };

  const openDiff = async (): Promise<void> => {
    const finding = findings[reconcileView.getSelectedIndex()];
    if (!finding || finding.classification !== "divergent") {
      return;
    }

    currentFinding = finding;
    diffView.content = renderDiff(await diffFinding(finding));

    mode = "diff";
    render();
  };

  const resolveDiff = async (action: (finding: Finding) => Promise<void>): Promise<void> => {
    if (!currentFinding || !detailProject) {
      return;
    }

    await action(currentFinding);
    currentFinding = null;
    await enterReconcile(detailProject);
  };

  await loadProjectCosts();
  fillProjects(projectsView, projects, projectCosts);

  render();

  renderer.keyInput.on("keypress", (key: KeyEvent) => {
    // In edit mode the focused Input/Textarea consumes typed characters itself;
    // here we only own the form-level keys, so `q`/`esc` never leak as commands.
    if (mode === "edit") {
      // Any keypress that isn't the escape we're waiting on clears the pending
      // discard hint — keep editing and the warning quietly retracts.
      if (editNotice && key.name !== "escape") {
        editNotice = null;
        render();
      }

      if (key.name === "escape") {
        if (isEditDirty() && editNotice === null) {
          editNotice = "unsaved changes — esc again to discard";
          render();
          return;
        }

        editNotice = null;
        closeEdit();
        mode = "skills";
        render();
        return;
      }

      if (key.ctrl && key.name === "s") {
        run(saveEdit);
        return;
      }

      // Ctrl+↑/↓ hop between blank-line block boundaries in the body. opentui has
      // no action for this, so the textarea ignores the chord and we drive it here.
      if (key.ctrl && (key.name === "up" || key.name === "down")) {
        moveBodyByParagraph(key.name === "down" ? 1 : -1);
        return;
      }

      if (key.name === "tab") {
        // Shift+Tab walks the fields backwards; the +length keeps the modulo positive.
        const step = key.shift ? -1 : 1;
        focusEditField((editFocus + step + editFields.length) % editFields.length);
        return;
      }

      return;
    }

    // Like edit mode, the focused name/description inputs consume typed text; we
    // own only the form-level keys, plus the arrows that steer the posture choice.
    if (mode === "create") {
      if (key.name === "escape") {
        closeCreate();
        mode = "skills";
        render();
        return;
      }

      if (key.ctrl && key.name === "s") {
        run(confirmCreate);
        return;
      }

      if (key.name === "tab") {
        const step = key.shift ? -1 : 1;
        focusCreateField((createFocus + step + createFields.length) % createFields.length);
        return;
      }

      if (createFocus === createPostureIndex) {
        if (key.name === "up") {
          createPosture.moveUp();
        }

        if (key.name === "down") {
          createPosture.moveDown();
        }
      }

      return;
    }

    if (key.name === "q") {
      renderer.destroy();
      process.exit(0);
    }

    if (key.name === "escape") {
      if (mode === "detail") {
        run(enterProjects);
        return;
      }

      if (mode === "skills" && bridgedReturn) {
        const project = bridgedReturn;
        bridgedReturn = null;
        run(() => openDetail(project));
        return;
      }

      if (mode === "reconcile" && detailProject) {
        const project = detailProject;
        run(() => openDetail(project));
        return;
      }

      if (mode === "diff" && detailProject) {
        const project = detailProject;
        currentFinding = null;
        run(() => enterReconcile(project));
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
      if (mode === "projects") {
        bridgedReturn = null;
        run(() => enterSkills(null));
      } else {
        run(enterProjects);
      }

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

      if (key.name === "p") {
        run(togglePin);
      }

      if (key.name === "h") {
        run(hideSelected);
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

      if (key.name === "e") {
        const skill = skills[detailView.getSelectedIndex()];
        if (skill) {
          bridgedReturn = detailProject;
          run(() => enterSkills(skill.name));
        }
      }

      if (key.name === "r" && detailProject) {
        const project = detailProject;
        run(() => enterReconcile(project));
      }
    }

    if (mode === "reconcile") {
      if (key.name === "up" || key.name === "k") {
        reconcileView.moveUp();
      }

      if (key.name === "down" || key.name === "j") {
        reconcileView.moveDown();
      }

      if (key.name === "d") {
        run(dedupSelected);
      }

      if (key.name === "return") {
        run(openDiff);
      }
    }

    if (mode === "diff") {
      if (key.name === "p") {
        run(() => resolveDiff(promote));
      }

      if (key.name === "x") {
        run(() => resolveDiff(discard));
      }

      if (key.name === "t") {
        run(() => resolveDiff(detach));
      }
    }

    if (mode === "skills") {
      if (key.name === "up" || key.name === "k") {
        skillsView.moveUp();
      }

      if (key.name === "down" || key.name === "j") {
        skillsView.moveDown();
      }

      if (key.name === "return") {
        const skill = ledgerRows[skillsView.getSelectedIndex()]?.skill;
        if (skill) {
          run(() => enterEdit(skill));
        }
      }

      if (key.name === "s") {
        const selected = ledgerRows[skillsView.getSelectedIndex()]?.skill.name;
        ledgerSort = NEXT_SORT[ledgerSort];
        ledgerHud.content = ledgerHudContent({ rows: ledgerBase, sort: ledgerSort });
        sortLedger();

        if (selected) {
          const index = ledgerRows.findIndex((row) => row.skill.name === selected);
          if (index >= 0) {
            skillsView.setSelectedIndex(index);
          }
        }

        render();
      }

      if (key.name === "n") {
        enterCreate();
      }
    }
  });

  renderer.start();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// One source of truth for the per-mode chrome: the panel title, the right-hand
// breadcrumb, and the footer key hints all derive from the same switch.
type Chrome = { title: string; breadcrumb: StyledText; keys: [string, string][] };

function chromeFor(opts: {
  mode: Mode;
  projects: Project[];
  skills: Skill[];
  detailProject: Project | null;
  bridgedReturn: Project | null;
  editingName: string | null;
}): Chrome {
  const project = opts.detailProject?.name ?? "project";

  switch (opts.mode) {
    case "posture":
      return {
        title: " NEW SKILL ",
        breadcrumb: crumb(["classify"]),
        keys: [
          ["o", "opt-in"],
          ["a", "always-on"],
          ["q", "quit"],
        ],
      };
    case "detail":
      return {
        title: ` ${project.toUpperCase()} `,
        breadcrumb: crumb([project]),
        keys: [
          ["↑↓", "move"],
          ["␣", "toggle"],
          ["e", "skill"],
          ["r", "reconcile"],
          ["esc", "back"],
          ["q", "quit"],
        ],
      };
    case "reconcile":
      return {
        title: ` RECONCILE · ${project.toUpperCase()} `,
        breadcrumb: crumb([project, "reconcile"]),
        keys: [
          ["↑↓", "move"],
          ["d", "dedup"],
          ["⏎", "diff"],
          ["esc", "back"],
          ["q", "quit"],
        ],
      };
    case "diff":
      return {
        title: ` DIFF · ${project.toUpperCase()} `,
        breadcrumb: crumb([project, "reconcile", "diff"]),
        keys: [
          ["p", "promote"],
          ["x", "discard"],
          ["t", "detach"],
          ["esc", "back"],
        ],
      };
    case "edit":
      return {
        title: ` EDIT · ${(opts.editingName ?? "skill").toUpperCase()} `,
        breadcrumb: crumb(["skills", opts.editingName ?? "skill"]),
        keys: [
          ["⇥/⇧⇥", "field"],
          ["⌃←→", "word"],
          ["⌃↑↓", "block"],
          ["⌃s", "save"],
          ["esc", "cancel"],
        ],
      };
    case "create":
      return {
        title: " NEW SKILL ",
        breadcrumb: crumb(["skills", "new"]),
        keys: [
          ["⇥/⇧⇥", "field"],
          ["↑↓", "posture"],
          ["⌃s", "create"],
          ["esc", "cancel"],
        ],
      };
    case "skills":
      return {
        title: ` SKILLS · ${opts.skills.length} `,
        breadcrumb: crumb(opts.bridgedReturn ? [opts.bridgedReturn.name, "skills"] : ["skills"]),
        keys: [
          ["↑↓", "move"],
          ["s", "sort"],
          ["⏎", "edit"],
          ["n", "new"],
          opts.bridgedReturn ? ["esc", opts.bridgedReturn.name] : ["⇥", "projects"],
          ["q", "quit"],
        ],
      };
    default:
      return {
        title: ` PROJECTS · ${opts.projects.length} `,
        breadcrumb: crumb(["projects"]),
        keys: [
          ["↑↓", "move"],
          ["⏎", "open"],
          ["⇥", "skills"],
          ["p", "pin"],
          ["h", "hide"],
          ["q", "quit"],
        ],
      };
  }
}

// Right-aligned navigation trail, rendered as "root › leaf" with the leaf lit.
function crumb(parts: string[]): StyledText {
  const chunks: TextChunk[] = [];
  parts.forEach((part, index) => {
    if (index > 0) {
      chunks.push(fg(C.dim)(" › "));
    }
    const last = index === parts.length - 1;
    chunks.push(last ? fg(C.accent)(part) : fg(C.muted)(part));
  });
  return new StyledText(chunks);
}

// The footer keybar: each binding is a bright key glyph followed by a muted
// label, with dim gutters between pairs — far easier to scan than a packed line.
function keybar(pairs: [string, string][]): StyledText {
  const chunks: TextChunk[] = [];
  pairs.forEach(([k, label], index) => {
    if (index > 0) {
      chunks.push(fg(C.dim)("    "));
    }
    chunks.push(bold(fg(C.accent)(k)), fg(C.muted)(` ${label}`));
  });
  return new StyledText(chunks);
}

function posturePromptFor(skill: string, remaining: number): StyledText {
  const tail = remaining > 1 ? `${remaining - 1} more to classify` : "last one";
  return new StyledText([
    fg(C.muted)("New skill detected  "),
    bold(fg(C.accent)(skill)),
    fg(C.fg)("\n\nHow should it default across your projects?\n\n"),
    bold(fg(C.accent)("  o  ")),
    fg(C.fg)("opt-in     "),
    fg(C.muted)("hidden everywhere until you enable it per project\n"),
    bold(fg(C.accent)("  a  ")),
    fg(C.fg)("always-on  "),
    fg(C.muted)("visible in every project\n\n"),
    fg(C.dim)(tail),
  ]);
}

function editInput(renderer: Renderer, id: string): InputRenderable {
  return new InputRenderable(renderer, {
    id,
    width: "100%",
    flexShrink: 0,
    backgroundColor: C.surface2,
    focusedBackgroundColor: C.surface3,
    textColor: C.fg,
    cursorColor: C.accent,
    keyBindings: UNDO_REDO,
  });
}

function editForm(
  renderer: Renderer,
  fields: { editName: InputRenderable; editDescription: InputRenderable; editBody: TextareaRenderable },
): BoxRenderable {
  const view = new BoxRenderable(renderer, {
    id: "edit",
    flexDirection: "column",
    width: "100%",
    flexGrow: 1,
  });

  // flexShrink: 0 keeps the label at its natural one-line height; without it a
  // tall body textarea would shrink the labels to zero and they vanish.
  const label = (text: string): TextRenderable =>
    new TextRenderable(renderer, {
      content: new StyledText([fg(C.dim)("▸ "), fg(C.muted)(text.toUpperCase())]),
      marginTop: 1,
      flexShrink: 0,
    });

  view.add(label("name"));
  view.add(fields.editName);
  view.add(label("description"));
  view.add(fields.editDescription);
  view.add(label("body"));
  view.add(fields.editBody);

  return view;
}

function createForm(
  renderer: Renderer,
  fields: {
    createName: InputRenderable;
    createDescription: InputRenderable;
    createPosture: SelectRenderable;
  },
): BoxRenderable {
  const view = new BoxRenderable(renderer, {
    id: "create",
    flexDirection: "column",
    width: "100%",
    flexGrow: 1,
  });

  // flexShrink: 0 keeps the label at its natural one-line height; without it a
  // tall body textarea would shrink the labels to zero and they vanish.
  const label = (text: string): TextRenderable =>
    new TextRenderable(renderer, {
      content: new StyledText([fg(C.dim)("▸ "), fg(C.muted)(text.toUpperCase())]),
      marginTop: 1,
      flexShrink: 0,
    });

  view.add(label("name"));
  view.add(fields.createName);
  view.add(label("description"));
  view.add(fields.createDescription);
  view.add(label("posture"));
  view.add(fields.createPosture);

  return view;
}

function projectSelect(renderer: Renderer, style: Record<string, unknown>): SelectRenderable {
  return new SelectRenderable(renderer, { id: "projects", ...style, options: [] });
}

function discoveryConfigFrom(config: ToolConfig): DiscoveryConfig {
  return {
    ...defaultDiscoveryConfig(),
    roots: config.roots,
    pins: config.pins,
    hides: config.hides,
  };
}

function fillProjects(
  view: SelectRenderable,
  projects: Project[],
  costs: Map<string, ProjectCost>,
): void {
  const selected = view.getSelectedIndex();

  view.options = projects.map((project) => ({
    name: project.name,
    description: projectRowText({ project, cost: costs.get(project.path) }),
  }));

  view.setSelectedIndex(Math.min(selected, Math.max(projects.length - 1, 0)));
}

// Each project row leads with its permanent context bill — the always-loaded
// description weight of its `on` skills — then the count and the path it lives at.
function projectRowText(opts: { project: Project; cost: ProjectCost | undefined }): string {
  const perm = `${fmtTokens(opts.cost?.permanent ?? 0)} perm`.padStart(10);
  const reach = `${opts.cost?.active ?? 0} skills`.padStart(9);

  return `${perm} · ${reach} · ${opts.project.path}`;
}

function fillReconcile(view: SelectRenderable, findings: Finding[]): void {
  const selected = view.getSelectedIndex();

  view.options = findings.map((finding) => ({
    name: finding.name,
    description: CLASSIFICATION[finding.classification],
  }));

  view.setSelectedIndex(Math.min(selected, Math.max(findings.length - 1, 0)));
}

const DIFF_STYLE: Record<DiffLine["kind"], { prefix: string; color: string }> = {
  same: { prefix: "  ", color: C.dim },
  added: { prefix: "+ ", color: C.accent },
  removed: { prefix: "- ", color: C.error },
};

function renderDiff(lines: DiffLine[]): StyledText {
  if (lines.length === 0) {
    return new StyledText([fg(C.muted)("(no differences)")]);
  }

  const chunks: TextChunk[] = [];
  lines.forEach((line, index) => {
    if (index > 0) {
      chunks.push(fg(C.dim)("\n"));
    }
    const { prefix, color } = DIFF_STYLE[line.kind];
    chunks.push(fg(color)(`${prefix}${line.text}`));
  });
  return new StyledText(chunks);
}

function fillDetail(opts: {
  detailView: SelectRenderable;
  skills: Skill[];
  matrix: ProjectMatrix | undefined;
}): void {
  const selected = opts.detailView.getSelectedIndex();

  opts.detailView.options = opts.skills.map((skill) => ({
    name: skill.name,
    description: detailRowText({ skill, state: opts.matrix?.states[skill.name] ?? "off" }),
  }));

  opts.detailView.setSelectedIndex(selected);
}

// A detail row keeps the on/off glyph (descriptions render as one flat colour, so
// the glyph is what carries state), then the weight bar and the raw split. Only an
// `on` skill's description is actually loaded in this project; the glyph says which.
function detailRowText(opts: { skill: Skill; state: EffectiveState }): string {
  const label = STATE[opts.state].label.padEnd(22);
  const bar = weightBar({
    description: opts.skill.tokens.description,
    body: opts.skill.tokens.bodyAndReferences,
    width: 12,
  });
  const raw = `d~${fmtTokens(opts.skill.tokens.description)} b~${fmtTokens(opts.skill.tokens.bodyAndReferences)}`;

  return `${label} ▕${bar}▏ ${raw}`;
}

// Reads the matrix column-wise into "which projects use skill X". Only a fully-on
// effective state counts as use; name-only / user-invocable-only are not listed.
function reverseUsage(matrix: ProjectMatrix[], projects: Project[]): Record<string, string[]> {
  const nameByPath = new Map(projects.map((project) => [project.path, project.name]));
  const usage: Record<string, string[]> = {};

  for (const project of matrix) {
    const projectName = nameByPath.get(project.path) ?? project.path;

    for (const [skill, state] of Object.entries(project.states)) {
      if (state === "on") {
        (usage[skill] ??= []).push(projectName);
      }
    }
  }

  return usage;
}

const LEDGER_COMPARATORS: Record<LedgerSort, (a: LedgerRow, b: LedgerRow) => number> = {
  perm: (a, b) => b.permanent - a.permanent || a.skill.name.localeCompare(b.skill.name),
  body: (a, b) => b.skill.tokens.bodyAndReferences - a.skill.tokens.bodyAndReferences,
  proj: (a, b) => b.activeProjects - a.activeProjects || a.skill.name.localeCompare(b.skill.name),
  name: (a, b) => a.skill.name.localeCompare(b.skill.name),
};

const NEXT_SORT: Record<LedgerSort, LedgerSort> = {
  perm: "body",
  body: "proj",
  proj: "name",
  name: "perm",
};

const SORT_LABEL: Record<LedgerSort, string> = {
  perm: "custo permanente ↓",
  body: "body ↓",
  proj: "projetos ↓",
  name: "nome ↑",
};

// Token counts are heuristic estimates, so a compact "1.4k" reads as honestly
// approximate as the underlying number; exact figures would imply false precision.
function fmtTokens(count: number): string {
  if (count < 1000) {
    return String(count);
  }

  return `${(count / 1000).toFixed(1)}k`;
}

// A fixed-width block bar splitting a skill's footprint into the always-paid
// description (█) and the on-demand body+references (░). A row that is mostly █ is
// pure overhead in every project that keeps the skill visible.
function weightBar(opts: { description: number; body: number; width: number }): string {
  const total = opts.description + opts.body;
  const filled = total === 0 ? 0 : Math.round((opts.description / total) * opts.width);

  return `${"█".repeat(filled)}${"░".repeat(opts.width - filled)}`;
}

// The totals banner above the list. The headline is the context paid on every
// invocation across all projects, regardless of which skills are actually used.
function ledgerHudContent(opts: { rows: LedgerRow[]; sort: LedgerSort }): StyledText {
  if (opts.rows.length === 0) {
    return new StyledText([fg(C.muted)("no skills installed")]);
  }

  const totalPermanent = opts.rows.reduce((sum, row) => sum + row.permanent, 0);
  const own = opts.rows.filter((row) => row.skill.origin === "own").length;
  const activations = opts.rows.reduce((sum, row) => sum + row.activeProjects, 0);
  const top = opts.rows.reduce((heaviest, row) => (row.permanent > heaviest.permanent ? row : heaviest));

  return new StyledText([
    ...hudStat("Σ sempre carregada", `${fmtTokens(totalPermanent)} tok`),
    HUD_SEP,
    ...hudStat("skills", `${opts.rows.length}`),
    fg(C.dim)(` (${own} own / ${opts.rows.length - own} ext)`),
    HUD_SEP,
    ...hudStat("ativações", `${activations}`),
    fg(C.fg)("\n"),
    ...hudStat("mais pesada", `${top.skill.name} ${fmtTokens(top.permanent)}`),
    HUD_SEP,
    ...hudStat("ordenado por", SORT_LABEL[opts.sort]),
  ]);
}

const HUD_SEP = fg(C.dim)("     ");

function hudStat(label: string, value: string): TextChunk[] {
  return [fg(C.muted)(`${label} `), bold(fg(C.accent)(value))];
}

// The per-project totals banner. The headline is the context this single project
// always pays for — the description weight of its `on` skills — paired with the
// body+references it would only pay on invocation.
function detailHudContent(opts: { skills: Skill[]; matrix: ProjectMatrix | undefined }): StyledText {
  const states = opts.matrix?.states ?? {};
  const onSkills = opts.skills.filter((skill) => states[skill.name] === "on");
  const permanent = onSkills.reduce((sum, skill) => sum + skill.tokens.description, 0);
  const onDemand = onSkills.reduce((sum, skill) => sum + skill.tokens.bodyAndReferences, 0);

  return new StyledText([
    ...hudStat("Σ sempre carregada", `${fmtTokens(permanent)} tok`),
    HUD_SEP,
    ...hudStat("skills on", `${onSkills.length}/${opts.skills.length}`),
    HUD_SEP,
    ...hudStat("body sob demanda", `${fmtTokens(onDemand)} tok`),
  ]);
}

function ledgerRowText(opts: { row: LedgerRow; totalProjects: number }): string {
  const { row, totalProjects } = opts;
  const origin = (row.skill.origin === "own" ? "own" : "ext").padEnd(3);
  const bar = weightBar({
    description: row.skill.tokens.description,
    body: row.skill.tokens.bodyAndReferences,
    width: 12,
  });
  const perm = `${fmtTokens(row.permanent)} perm`.padStart(10);
  const reach = `${row.activeProjects}/${totalProjects} proj`.padStart(9);
  const raw = `d~${fmtTokens(row.skill.tokens.description)} b~${fmtTokens(row.skill.tokens.bodyAndReferences)}`;

  return `${origin} ▕${bar}▏ ${perm} · ${reach} · ${raw}`;
}

function fillLedger(opts: {
  skillsView: SelectRenderable;
  rows: LedgerRow[];
  totalProjects: number;
}): void {
  const selected = opts.skillsView.getSelectedIndex();

  opts.skillsView.options = opts.rows.map((row) => ({
    name: row.skill.name,
    description: ledgerRowText({ row, totalProjects: opts.totalProjects }),
  }));

  opts.skillsView.setSelectedIndex(Math.min(selected, Math.max(opts.rows.length - 1, 0)));
}
