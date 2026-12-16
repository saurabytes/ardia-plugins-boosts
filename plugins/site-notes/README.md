# Site Notes for Ardia

Per-site notes that resurface when you return. Site Notes keeps one plain
markdown file per host — `monarch.com.md`, `app.monarch.com.md` — in a
folder you control, and shows the matching note in the dock whenever you
land on that site. No database, no lock-in: the files work in any notes
app, editor, or git repo.

## Install

1. Copy this folder to `~/.config/ardia/plugins/site-notes` (keep the folder name `site-notes`).
2. In Ardia, open **Settings › Plugins** and enable **Site Notes**.
3. The Site Notes dock opens on the right. It hot-reloads when plugin files change; use the Plugin Inspector (⌥⇧⌘P) if anything looks off.

Requires a manifest-3 Ardia (plugin API 1).

## Usage

- **This site** shows the active tab's host and its note state: an own
  note, a note inherited from a parent domain, or no note yet.
- **Quick add** appends one dated bullet (`- [2026-12-16] your line`) to
  the shown note, creating the site's note file on first use. Press
  Enter to append.
- **Preview** renders the note's markdown in the panel.
- **Edit file** opens the `.md` file in your default editor; **Paste
  append / Paste replace** bring clipboard text in; **Copy note** puts
  the full markdown (frontmatter + body) on the clipboard.
- **Pinned** notes sort first in All notes. With *Notify on pinned
  notes* on (off by default), landing on a pinned-note site sends one
  notification per tab session.
- **All notes** lists every note (pinned first, then recently updated).
  Click one to view/edit it; **Open site** opens its host in a new tab.
  The search box filters by host, title, and body text.
- **Folder & settings**: notes live in `~/.config/ardia/site-notes` by
  default (Ardia's config dir + `/site-notes`). Point the folder at a
  git checkout or notes vault from the panel; the choice is stored in
  Ardia's plugin storage (`site-notes.settings.v1`).
- The **Close** button hides the panel; reopen with **⇧⌘N** or the
  “Site Notes: Toggle Panel” command. “Site Notes: Quick Add” opens the
  panel on the current site; “Site Notes: Toggle Pin” pins/unpins the
  current site's note (creating one if needed).

## Inherited notes

A note belongs to a host, and subdomains inherit the nearest parent
domain's note when they have none of their own. A `monarch.com` note
shows on `app.monarch.com` marked *Inherited from monarch.com*; edits
then change the parent note until you **Create own note** for the
subdomain. Exact-host notes always win. `www.` is stripped, so
`www.monarch.com` and `monarch.com` share one note. Non-default ports
keep separate notes (`localhost:3000` ≠ `localhost:8080`); default ports
(80/443) are dropped.

## File format

One file per host, named `<host>.md` (ports become `localhost_3000.md`):

```markdown
---
host: monarch.com
title: Monarch quirks
createdAt: 2026-12-16T06:00:00.000Z
updatedAt: 2026-12-16T06:05:00.000Z
pinned: true
---

- [2026-12-16] CSV export hides pending rows until they settle.
- [2026-12-16] The 8298 account is the real brokerage.
```

The `host:` frontmatter field is authoritative; the filename is only a
stable address for the file, so hand-renamed files keep working. Edit
files directly — the panel watches the folder and reloads (300 ms
debounce). Keep the folder in git for history and sync; Site Notes
never writes outside the notes folder.

## Editing model and limits

Ardia's `TextInput` widget is single-line only, so the panel is built
for short captures: quick-add bullets, title edits, and clipboard
paste. Long-form writing belongs in your editor via **Edit file**; the
preview updates when you save. Caps keep files bounded: note bodies
60,000 characters, titles 200, quick-add lines 1,000, at most 500 notes
loaded (extras are reported in the panel's problems list, as are
duplicate-host files — the first file for a host wins). The rendered
preview uses Ardia's Markdown widget (256 KiB source cap; note bodies
stay well under it).

## How it works

- `src/notes.ts` — pure logic: host normalization + parent-domain
  chains, filename sanitizing, frontmatter build/parse round-trip, note
  sanitizing, quick-add bullets, sorting, search, inherited-note
  resolution. No host imports.
- `src/engine.ts` — file-backed storage, folder watch with debounced
  reload, panel lifecycle (`panelOpens` counting), settings persistence,
  and pinned-note notifications behind a `Host` interface, so it is
  testable with a fake host.
- `src/panel.tsx` — the dock panel (runtime-registered dock, so
  Close/reopen works; render-driven auto-select follows the active tab
  on reopen and tab switch).
- `src/host.ts` — the real Ardia host adapter (`ardia/fs`, `ardia/tabs`,
  `ardia/chrome`, `ardia/storage`, `ardia/process`).
- `src/main.ts` — command handling and tab-event wiring for pinned
  notifications.

## Develop

```sh
node --test test/*.test.ts
bun build src/main.ts src/panel.tsx --external 'ardia/*' --outdir /tmp/site-notes-build
```

Tests cover the pure logic and the engine against a fake host
(in-memory files, watch callbacks, docks, notifications). Live behavior
— dock rendering, the Markdown preview, folder watching on a real
filesystem — is verified in Ardia itself.
