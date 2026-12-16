# Clipper for Ardia

Save web research as markdown files. Clipper captures the readable text of a page — or just your selection — and writes one plain `.md` file per clip into a folder you control, with YAML frontmatter for title, URL, timestamp, and source. No database, no lock-in: the files work in any notes app, editor, or git repo.

## Install

1. Copy this folder to `~/.config/ardia/plugins/clipper` (keep the folder name `clipper`).
2. In Ardia, open **Settings › Plugins** and enable **Clipper**.
3. The Clipper dock opens on the right. It hot-reloads when plugin files change; use the Plugin Inspector (⌥⇧⌘P) if anything looks off.

Requires a manifest-3 Ardia (plugin API 1).

## Usage

- **Clip selection** (panel button, **⌘⇧C**, or the “Clipper: Clip Selection” command): saves the text you have selected, followed by the page text for context. With nothing selected it falls back to the page text.
- **Clip page** (panel button or “Clipper: Clip Page”): saves the readable main text of the page — the largest `<article>`/`<main>` block, or the densest text block when the page has neither.
- Clipping reloads the tab once. Ardia applies runtime page scripts on navigation only, so the reload is how the capture script gets into the page; your scroll position and form state reload with it.
- **Recent clips** lists the newest clips with source and date. **Open** opens the file in your default markdown app; **Copy** puts the full markdown on the clipboard.
- The **Close** button hides the panel; reopen it with the “Clipper: Toggle Panel” command. Clipping from the shortcut works with the panel hidden.
- **Folder**: clips land in `~/Documents/Ardia Clips` by default. Point the folder at a notes vault or a git checkout from the panel; the choice is stored in Ardia's plugin storage.

## File format

One file per clip, named `YYYY-MM-DD-<slug>.md` (deduped with `-2`, `-3`, …):

```markdown
---
title: "Research: A Study"
url: "https://example.com/study"
clipped: 2026-12-16T06:00:00.000Z
source: example.com
---

# Research: A Study

## Selection

The key sentence you selected.

## Page text

The readable text of the page, as clean paragraphs.
```

Page clips without a selection put the page text directly under the title. Captured text is capped at 20,000 characters per field.

## How it works

- `src/capture.ts` — the in-page capture script (ISOLATED world). Extracts `window.getSelection()` and the main text (headings, paragraphs, list items, blockquotes from the best article-like block), then sends both over the Ardia plugin bridge (`clipper:captured`).
- `src/clip.ts` — pure logic: slugify, YAML frontmatter, markdown assembly, filename dedupe, payload sanitizing. No host imports.
- `src/engine.ts` — capture orchestration (register script → reload tab → await bridge reply) and file storage behind a `Host` interface, so it is testable with a fake host.
- `src/panel.tsx` — the dock panel (runtime-registered dock, so Close/reopen works even though Ardia's dock rails have no built-in close gesture).
- `src/host.ts` — the real Ardia host adapter (`ardia/fs`, `ardia/scripts`, `ardia/tabs`, `ardia/chrome`, …).

## Develop

```sh
node --test test/*.test.ts
bun build src/main.ts src/panel.tsx --external 'ardia/*' --outdir /tmp/clipper-build
```

Tests cover the pure logic and the engine's write flow against a fake host (in-memory files, scripts, docks). Live behavior — capture extraction on real pages, dock rendering — is verified in Ardia itself; the capture script's block scoring is heuristic, so odd pages may clip navigation text or miss sidebars.
