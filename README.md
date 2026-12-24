<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/ardia-logo-dark.svg">
    <img src="assets/ardia-logo-light.svg" alt="Ardia" width="180">
  </picture>
</p>

# Ardia Plugins

Personal plugins for the [Ardia browser](https://ardia.dev), built against
Ardia's manifest-3 plugin system. Each plugin is a folder under `plugins/`
with its own README, tests, and install steps.

| Plugin | What it does |
| --- | --- |
| [Boosts](plugins/boosts/) | Arc-style per-site customization: CSS overrides, zaps, rules, tints, fonts — stored as plain files you can keep in git. The panel opens beside the page, in its own window, or in Ardia's dock. |

## Install

Copy a plugin folder to `~/.config/ardia/plugins/<id>` and enable it in
Ardia Settings › Plugins. Ardia hot-reloads plugins on file changes.

## Development

- Pure logic lives in `src/*.ts` modules with no host imports; host adapters
  bind them to Ardia's `ardia/*` modules.
- Tests: `node --test test/*.test.ts` (Node 24 type-stripping).
- Bundle check: `bun build src/main.ts src/panel.tsx --external 'ardia/*' --outdir /tmp/boosts-build`.
  The tests do not compile `panel.tsx`, so run both.
- Manifest check: `ardia plugins check .`

## Deploy plugins locally (copy mode)

Symlinks in `~/.config/ardia/plugins` can be unreliable for Ardia plugin loading. Use the deploy script to copy real folders instead:

```bash
# deploy all plugins from this repo
scripts/deploy-plugins.sh

# deploy only Boosts
scripts/deploy-plugins.sh boosts
```

By default this deploys to `~/.config/ardia/plugins` and backs up any existing target as `<name>.bak-<timestamp>` before copying.
