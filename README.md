# Ardia Plugins

Personal plugins for the [Ardia browser](https://ardia.dev), built against
Ardia's manifest-3 plugin system. Each plugin is a folder under `plugins/`
with its own README, tests, and install steps.

| Plugin | What it does |
| --- | --- |
| [Boosts](plugins/boosts/) | Arc-style per-site customization: CSS overrides, zaps, rules, tints, fonts — stored as plain files you can keep in git. Panel docks or pops out as a floating, draggable card. |
| [Clipper](plugins/clipper/) | Save pages and selections as markdown files with frontmatter — research that lands in your folder, not a sync database. |
| [GitHub Companion](plugins/github-companion/) | Dock with your open PRs, review requests, and check-rollup status across watched repos. |
| [Reader](plugins/reader/) | Distraction-free article view: density-scored extraction, reading time, copy as markdown. ⇧⌘R toggles. |

## Install

Copy a plugin folder to `~/.config/ardia/plugins/<id>` and enable it in
Ardia Settings › Plugins. Ardia hot-reloads plugins on file changes.

## Development

- Pure logic lives in `src/*.ts` modules with no host imports; host adapters
  bind them to Ardia's `ardia/*` modules.
- Tests: `node --test test/*.test.ts` (Node 24 type-stripping).
- Bundle check: `bun build src/main.ts src/panel.tsx --external 'ardia/*'`.
