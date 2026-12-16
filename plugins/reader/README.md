# Reader — distraction-free reading for Ardia

Reader extracts the article from the current page and shows it in a clean
floating card: title, byline, reading time, adjustable type size, and
copy-as-Markdown. No sidebars, no popups, no clutter.

## Install

1. Copy this folder to `~/.config/ardia/plugins/reader/` (or zip it and
   install from Settings › Plugins).
2. Enable **Reader** in Settings › Plugins.

Requires a manifest-3 Ardia (host API 1).

## Usage

- **⇧⌘R** (or the “Reader: Toggle Reading View” command) toggles Reader on
  the active tab. The tab reloads once so the extractor can run, then the
  reading card appears.
- **S / M / L** in the card header adjusts the reading type size. The
  choice is remembered for the rest of the browser session.
- **Copy markdown** copies the article (title, byline, body) as Markdown.
- **Close**, ⇧⌘R again, navigating the tab to another page, closing the
  tab, or switching to another tab all end the reading session. Boosts
  and other page customizations keep working underneath; Reader only
  reads the page, it never modifies it.

## How extraction works

1. Toggling registers a one-shot extractor script for the tab's host and
   reloads the tab (runtime scripts apply on navigation).
2. The script builds a simplified DOM tree (tag, normalized text, link
   text, children; capped at 4,000 nodes) and sends it to the plugin over
   the Ardia bridge.
3. The plugin scores candidate containers by **paragraph mass** — the
   characters living inside real paragraphs — discounted by link density
   (squared, so link farms collapse). Paragraphs inside `nav`, `aside`,
   `header`, `footer`, and `form` subtrees never count. The winner is the
   tightest (deepest) container scoring at least 75% of the best score,
   with `<article>`/`<main>` preferred when they score at least 60% of
   the best. Below ~250 characters of paragraph mass, Reader reports
   “Couldn't find an article on this page.”
4. The script walks the winning container in the live DOM and returns
   structured blocks (headings, paragraphs, quotes, list items, images;
   capped at 400). If that walk comes back empty — very large pages can
   drift the tree/DOM mapping — the plugin derives blocks from the tree
   it already scored.
5. Blocks convert to Markdown and render with Ardia's native Markdown
   widget (`{ source: string }`, 256 KiB cap). The widget has no image
   block type, so images render as their alt text/link rather than
   inline pictures; the copied Markdown keeps full `![alt](src)` syntax.

Title comes from the first `<h1>` in the article (or the document title);
byline from `meta[name=author]` / `article:author`, `[rel=author]`, or a
byline element. Reading time is words ÷ 200, rounded up.

## Known limits

- The Markdown widget sets its own fixed type sizes per block; the S/M/L
  control adjusts the reading container's size class (and the card's
  header scales with it). If a future Ardia makes the widget inherit
  container type size, S/M/L will scale the body text too with no plugin
  change.
- Extraction is heuristic. App-like pages, dashboards, and link indexes
  have no article to find and get the error state. Paywalled text that
  never reaches the DOM can't be extracted.
- The tab reload on toggle is inherent to Ardia's runtime scripts; any
  unsaved form state on the page is lost, as with a manual reload.

## Development

```sh
node --test test/*.test.ts          # unit tests (pure logic + engine)
bun build src/main.ts src/panel.tsx --external 'ardia/*'   # bundle check
```

Layout:

- `src/extract.ts` — pure logic: container scoring, tree → blocks,
  blocks → Markdown, reading time, payload sanitation. No host imports.
- `src/extractor.ts` — the in-page script (tree builder + DOM block walk)
  as a string, mirroring `extract.ts` rules against the live DOM.
- `src/engine.ts` — session lifecycle behind a `Host` interface
  (fake-host tested): script registration, overlay slot, bridge handling,
  cleanup on toggle/navigation/tab switch, extraction timeout.
- `src/host.ts` — adapter to Ardia's host modules.
- `src/panel.tsx` — the overlay reading card (polls engine state).
- `src/main.ts` — command, bridge, and tab-event wiring.
