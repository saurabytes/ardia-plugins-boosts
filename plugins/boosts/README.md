# Boosts for Ardia

Arc-style Boosts for the [Ardia](https://docs.ardia.dev/docs/plugins) browser: per-site CSS overrides you control from a dock panel — color tinting, invert lightness, hue/brightness/contrast/saturation, fonts, size, text case, element zapping, per-element CSS rules, and custom CSS/JS files.

Boosts are **plain files**. Each boost is a folder with `boost.json`, `styles.css`, and `script.js`, so you can edit them in any editor, keep the whole boosts folder in git, and manage everything from the plugin panel. Changes to files on disk apply live.

## Install

Requires a manifest-3-capable Ardia build (commands are reliable on 0.2.51-nightly.6 or later).

1. Copy this `boosts` folder to `~/.config/ardia/plugins/boosts` (or run `ardia plugins install ./boosts` if you use the Ardia CLI).
2. In Ardia, open **Settings › Plugins**, find **Boosts**, and turn it on.
3. Review **What it gets**. Boosts declares page-scripts access because a boost can target any site *you* choose — the plugin only registers styles/scripts for sites you explicitly boost, plus the element picker while you are zapping or styling. It also declares filesystem access (to read/write your boost files and import from Arc), tabs/browser (to find and reload the active tab), clipboard (paste/copy CSS), and the `open` program (to open files and folders in your editor/Finder). Everything stays local; the plugin makes no network requests.
4. Open the **Boosts** dock (right edge), or use the command bar: “Boosts: New Boost for This Site”.

Two example boosts (Wikipedia reading, YouTube focus) are seeded **disabled** on first run so you can see the file format without anything changing.

## Using Boosts

- **Boost this site** creates a boost for the active tab's domain (including subdomains). Multiple boosts can apply to one site; toggle each independently. `⌘⌥B` toggles the site's primary boost. A paintbrush-style entry also appears in the page menu (**Plugin actions…**).
- **Color**: pick a tint swatch or enter a hex color. Auto text keeps body text readable on the tint; “Tint Ardia chrome” also recolors Ardia's own UI for that site. **Invert lightness** is a dark-mode toggle. Hue rotate, brightness, contrast, and saturation sliders mirror Arc's advanced color controls (photos/videos are counter-filtered for invert/hue). **Shuffle** randomizes tint + font, like Arc's dice. **Reset colors** restores the site's own palette.
- **Type**: Arc's font list (Helvetica Neue, Avenir Next, Futura, Georgia, Iowan Old Style, Charter, Menlo, Comic Sans MS), size 90–150%, and text case. Code and icon fonts keep theirs.
- **Zap element**: the tab reloads once, then click elements to hide them. Each zap lands on the zap shelf; **Restore** brings it back. When similar elements exist, **All ×N** widens the zap to all of them (Arc's “Zap All Related Elements”).
- **Style element**: click an element to create a CSS rule. The picker offers selector candidates (id / path / class); quick buttons add declarations (hide, bold, text size, width, rounded, flat, padding, text/background colors), and you can add any single-line declaration such as `letter-spacing: 0.02em !important`.
- **Copy styles**: click an element to copy its current computed styles into a new rule, ready to tweak into overrides. Each rule also has a **Copy CSS** button.
- **Custom CSS**: `styles.css` is appended after the generated controls, so your CSS wins. **Edit file** opens it in your default editor; saving applies live. Paste/Copy use the clipboard. Preset chips toggle ready-made blocks (reading width, unstick headers, calm motion, clear links, strong focus ring). Your CSS can use `var(--boost-tint)` / `var(--boost-accent)`. Migrated Arc Boost CSS also works: the plugin defines `--arc-palette-*` compatibility variables (background, foregroundPrimary/Secondary/Tertiary, min/maxContrastColor, focus, and friends) derived from the boost's tint, with neutral defaults when no tint is set — pick a tint to steer the palette.
- **Custom JavaScript**: `script.js` runs once per page load (use **Reload matching tabs** after edits). Default world is ISOLATED (DOM access, no page variables — same as Arc's extension-based boosts); MAIN is available per boost. In ISOLATED world your script gets a `boost` helper: `boost.host`, `boost.send(topic, payload)`, `boost.on(topic, handler)` over the Ardia plugin bridge. Errors are caught and logged as `[Boosts]`.
- **All off** is a kill switch: nothing is injected while it is on.
- **Panel**: the **Close** button (panel header), `⇧⌘B`, or the “Boosts: Toggle Panel” command hides/shows the panel. Boosts keep applying while it is hidden. (Ardia's dock rails have no built-in close gesture, so the plugin registers its dock at runtime to provide one.) The panel is site-first: when it opens — and when you switch to a tab on another site — it auto-selects that site's boost and shows quick actions on the This-site card (tint swatches, Shuffle, Zap, Style). The full editor is opt-in via **Customize**, with Color / Type / Zap & style / CSS rules / Custom CSS / Custom JS as collapsible sections; boost search lives in the All boosts section.
- **Pop out**: the **Pop out** button floats the panel as a card over the page (Ardia's `content.overlay` slot — plugins have no separate-window API). **Dock** returns it to the dock; **Close** dismisses the floating card; `⇧⌘B` while popped docks it back. Drag the title to move the card, drag the bottom-right corner to resize — position and size persist. The floating panel follows the active tab like the docked one.
- **Reload** (Edit boost): re-reads that boost's files from disk, reapplies them, and refreshes its open tabs — use it after editing `styles.css`/`script.js`/`boost.json` externally, or whenever the live page looks stale. (The folder watcher and live style updates cover most edits automatically; Reload is the force-sync.)
- **Resetting zaps**: each zap on the shelf has **Restore**. **Reset** (in Edit boost) clears all zaps, rules, and color/type controls for that boost, keeping its name, site patterns, and custom CSS/JS. You can also delete entries from the `zaps` array in `boost.json` directly.

CSS changes apply live to open tabs. JavaScript and the picker need one tab reload (content scripts only join a page on navigation) — the plugin reloads for you when you start the picker.

## Files and maintenance

Default boosts folder: `~/.config/ardia/boosts/`. Change it in the panel's **Folder & import** section — point it at a git checkout if you want versioned boosts. Layout:

```
boosts/
  reading-wikipedia-a1b2/
    boost.json    # name, site patterns, color/font/zap/rule controls
    styles.css    # your custom CSS (appended last)
    script.js     # your custom JavaScript
```

- `boost.json` is the source of truth for controls; the folder name is the boost id. Edit it by hand if you like — invalid patterns/selectors are dropped with a note in the panel.
- Site patterns are Chrome-style match patterns: `*://*.example.com/*` (domain + subdomains), `*://example.com/*` (exact host), `https://example.com/docs/*` (path-scoped).
- Limits: 24 boosts (Ardia caps a plugin at 32 styles + 32 scripts), 64 zaps and 32 rules per boost, 60k chars of CSS/JS per boost.

## Import from Arc

**Import from Arc** reads code Boosts from `~/Library/Application Support/Arc/boosts/` (each is an unpacked extension: `manifest.json` + CSS/JS files) and converts them into boost folders, skipping duplicates. Arc stops working on **December 22, 2026**, so import while the files are handy — they stay on disk afterward either way.

Arc Boosts made only with the simple editor (zap/font/color/zoom, no code) live in Arc's sync database, not in files, so they cannot be imported automatically; recreate those with the panel controls (they take seconds). Arc's color palettes and `--arc-*` variables don't convert; plain CSS/JS does.

## Troubleshooting

- **Boost didn't apply**: check the boost is On, “All off” is off, and the pattern matches the tab (subdomains toggle). For JS, reload the tab.
- **Picker didn't appear**: it starts after the tab reloads; if the page is not http/https it can't run. Esc or Done ends it; it also times out after 3 minutes.
- **Colors look off / fixed headers shifted**: hue/invert use CSS filters on `html`, which can affect fixed-position elements on some sites. Lower the effect or use tint + rules instead.
- **Plugin Inspector** (`⌥⇧⌘P`) shows registered styles/scripts, bridge clients, and console errors. Safe Mode (`⌘⌥⇧R`) pauses all plugins if anything misbehaves.
- **Panel shows a folder problem**: a `boost.json` with no valid pattern is skipped and reported; fix the pattern in the file or the panel.

## Development

```
node --test test/boosts.test.ts test/engine.test.ts   # 25 tests: CSS generation, patterns, engine, Arc import
python3 ../tools/validate-boosts.py                    # manifest checks against Ardia's rules
```

Source layout: `src/boosts.ts` (pure logic), `src/engine.ts` (file-backed engine, host-injected), `src/host.ts` (Ardia host adapter), `src/picker.ts` (in-page element picker), `src/panel.tsx` (dock UI), `src/main.ts` (commands + bridge). Ardia hot-reloads the plugin when you save files in its folder.
