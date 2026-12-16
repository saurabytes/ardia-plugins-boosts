# Ardia Plugins

Personal plugins for the [Ardia browser](https://ardia.dev), built against
Ardia's manifest-3 plugin system. Each plugin is a folder under `plugins/`
with its own README, tests, and install steps.

| Plugin | What it does |
| --- | --- |
| [Boosts](plugins/boosts/) | Arc-style per-site customization: CSS overrides, zaps, rules, tints, fonts — stored as plain files you can keep in git. Panel docks or pops out as a floating card. |

## Install

Copy a plugin folder to `~/.config/ardia/plugins/<id>` and enable it in
Ardia Settings › Plugins. Ardia hot-reloads plugins on file changes.

## Development

- Pure logic lives in `src/*.ts` modules with no host imports; host adapters
  bind them to Ardia's `ardia/*` modules.
- Tests: `node --test test/*.test.ts` (Node 24 type-stripping).
- Bundle check: `bun build src/main.ts src/panel.tsx --external 'ardia/*'`.
