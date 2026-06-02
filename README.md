# skills-manager

A terminal UI for managing Claude Code skills and their per-project enablement.

It discovers your projects (git repos under your home plus directories Claude
has been used in), lists the skills installed under `~/.claude/skills`, and lets
you toggle a skill's effective state per project. Toggles are written to that
project's `.claude/settings.local.json`, honoring the `local > project > user`
settings cascade.

> Requires [Bun](https://bun.sh) at runtime (the TUI is built on `@opentui/core`,
> which loads a native Zig core via Bun's FFI). Node alone will not work.

## Use

Run it without installing:

```bash
bunx @juicerq/skills-manager
```

Or install the `skills-manager` command globally:

```bash
bun install -g @juicerq/skills-manager
skills-manager
```

## Develop

```bash
bun install     # install dependencies
bun start       # run from source
bun test        # run the test suite
bun run typecheck
```

## Layout

- `src/overrides-engine.ts` — pure resolution of effective skill state across
  the settings cascade (no I/O).
- `src/overrides-engine-io.ts` — reading/writing the user and project settings
  files.
- `src/skill-store.ts` — listing installed skills and classifying them as own
  vs. external.
- `src/project-discovery.ts` — finding and ranking candidate projects.
- `src/frontmatter.ts` — parsing `SKILL.md` frontmatter.
- `src/tui/app.ts` — the terminal UI.
