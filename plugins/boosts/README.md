# Boosts for Ardia

Arc-style Boosts for the [Ardia](https://docs.ardia.dev/docs/plugins) browser: per-site CSS overrides you control from a side panel — color tinting, invert lightness, hue/brightness/contrast/saturation, fonts, size, text case, element zapping, per-element CSS rules, and custom CSS/JS files.

Boosts are **plain files**. Each boost is a folder with `boost.json`, `styles.css`, and `script.js`, so you can edit them in any editor, keep the whole boosts folder in git, and manage everything from the plugin panel. Turn on **Live watch** to have saved edits apply right away.

## Install

Requires a manifest-3-capable Ardia build (commands are reliable on 0.2.51-nightly.6 or later).

1. Copy this `boosts` folder to `~/.config/ardia/plugins/boosts` (or run `ardia plugins install ./boosts` if you use the Ardia CLI).
2. In Ardia, open **Settings › Plugins**, find **Boosts**, and turn it on.
3. Review **What it gets**. Boosts declares page-scripts access because a boost can target any site *you* choose — the plugin only registers styles/scripts for sites you explicitly boost, plus the element picker while you are zapping or styling. It also declares filesystem access (to read/write your boost files), tabs/browser (to find and reload the active tab), clipboard (paste/copy CSS), and the `open` program (to open files and folders in your editor/Finder). Everything stays local; the plugin makes no network requests.
4. Press `⇧⌘B` to open the panel beside the page, or use the command bar: “Boosts: New Boost for This Site”.

Two example boosts (Wikipedia reading, YouTube focus) are seeded **disabled** on first run so you can see the file format without anything changing.

## Using Boosts

- **Boost this site** creates a boost for the active tab's domain (including subdomains). Multiple boosts can apply to one site; toggle each independently. `⌘⌥B` toggles the site's primary boost. A paintbrush-style entry also appears in the page menu (**Plugin actions…**).
- **Color**: pick a tint swatch or enter a hex color. Auto text keeps body text readable on the tint; “Tint Ardia chrome” also recolors Ardia's own UI for that site. **Invert lightness** is a dark-mode toggle. Hue rotate, brightness, contrast, and saturation sliders mirror Arc's advanced color controls: drag or click the track, use − and + for single steps, or click the value to reset it (photos/videos are counter-filtered for invert/hue). **Shuffle** randomizes tint + font, like Arc's dice. **Reset colors** restores the site's own palette.
- **Type**: Arc's font list (Helvetica Neue, Avenir Next, Futura, Georgia, Iowan Old Style, Charter, Menlo, Comic Sans MS), size 90–150%, and text case. Code and icon fonts keep theirs.
- **Zap element**: a bar appears at the bottom of the page, then click elements to hide them. `↑` or right-click selects a bigger area, such as the whole card, and `↓` a smaller one. The bar says **Hid** once a zap is saved, and its **Undo** takes back the last zap of this round. **Done** or Esc finishes, and so does changing anything else in the boost. The tab reloads first only when the page has no live Boosts script, for example after a boost changed since the page loaded. Each zap lands on the zap shelf; **Restore** brings it back, and a zap that matches nothing is marked **Not found on this page** when the page can be checked. When similar elements exist, **All ×N** widens the zap to all of them (Arc's “Zap All Related Elements”).
- **Style element**: click an element to create a CSS rule. The picker offers selector candidates (id / path / class); quick buttons add declarations (hide, bold, text size, width, rounded, flat, padding, text/background colors), and you can add any single-line declaration such as `letter-spacing: 0.02em !important`. `!important` declarations also win over sites that put their own `!important` rules in CSS layers, and over `!important` in your `styles.css` for the same element and property.
- **Copy styles**: click an element to copy its current computed styles into a new rule, ready to tweak into overrides. Each rule also has a **Copy CSS** button.
- **Custom CSS**: `styles.css` is appended after the generated controls, so your CSS wins over them, except for zaps and `!important` element rules. **Edit file** opens it in your default editor; click **Apply** after saving, or turn on **Live watch** to apply on save. Panel changes are made on top of what is on disk, so edits from your editor are kept. Paste/Copy use the clipboard. Preset chips toggle ready-made blocks (reading width, unstick headers, calm motion, clear links, strong focus ring). Your CSS can use `var(--boost-tint)` / `var(--boost-accent)`. Migrated Arc Boost CSS also works: the plugin defines `--arc-palette-*` compatibility variables (background, foregroundPrimary/Secondary/Tertiary, min/maxContrastColor, focus, and friends) derived from the boost's tint, with neutral defaults when no tint is set — pick a tint to steer the palette.
- **Custom JavaScript**: `script.js` runs once per page load (use **Reload matching tabs** after edits). Default world is ISOLATED (DOM access, no page variables — same as Arc's extension-based boosts); MAIN is available per boost. In ISOLATED world your script gets a `boost` helper: `boost.host`, `boost.send(topic, payload)`, `boost.on(topic, handler)` over the Ardia plugin bridge. Errors are caught and logged as `[Boosts]`.
- **All off** is a kill switch: nothing is injected while it is on.
- **Panel**: `⇧⌘B` or “Boosts: Toggle Panel” opens the panel in Ardia's dock beside the page, and closes it again. Ardia draws docks in every window, so the panel shows in all of them and follows the window you are using. **Left** / **Right** switches sides. Boosts keep applying while the panel is closed, and it never opens by itself at startup.
- **Panel style** (behind the gear in the panel header): **Dock** (default) works as described above. **This tab only** opens the panel beside the page of the current tab, without splitting the page. Other tabs keep their full width until you press `⇧⌘B` there too, and each tab keeps its own panel, set to its own site, until you close it. Drag the inner edge to resize it; all tabs share the width. This style needs Ardia 0.2.53-nightly.8 or later, because older versions lose the page after a click in the panel. On those it isn't offered, and Boosts uses the dock. **Split pane** opens a split beside the current page instead, so each window has its own panel. In that style `⇧⌘B` brings the panel to the tab you are on, or docks a pop-out back, and Boosts uses a separate window when the page is already in a three-pane or stacked split.
- **Undo** and **Redo**: step back and forward through your last 50 boost changes, including zaps, new boosts, and deletes. `⌘⌥Z` and `⌘⌥⇧Z` do the same. The list covers all sites and lasts until Ardia restarts or the boosts folder changes. A change you have since edited in another editor is left alone, and the panel says so.
- **This site**: the panel selects the current site's boost and shows quick actions (tint swatches, Shuffle, Zap, Style, Edit CSS). **Edit** opens the full editor: Color, Type, Zap & style, CSS rules, Custom CSS, Custom JavaScript, and Boost settings (name, site pattern, reload, duplicate, reset, delete).
- **Pop out**: moves the panel to its own window. From **This tab only**, that window stays with its tab and site while you browse elsewhere, **Dock** puts it back in that tab, and closing the tab closes it. From the other styles, it follows the active tab of the window it came from, and **Dock** brings it back.
- **Live watch** (off by default): watches the boost files and applies CSS and `boost.json` edits as you save, without a reload. JavaScript still needs a reload.
- **Rescan** (behind the gear, under Folder) picks up boost folders added or removed outside the panel, for example after a `git pull`.
- **Apply** re-reads one boost's files and applies them. **Reload tab** does the same and also reloads its open pages, which JavaScript changes need.
- **Resetting zaps**: each zap on the shelf has **Restore**. **Reset edits** (in the editor) clears all zaps, rules, and color/type controls for that boost, keeping its name, site patterns, and custom CSS/JS. You can also delete entries from the `zaps` array in `boost.json` directly.

Changes made in the panel apply live to open tabs. JavaScript changes need a tab reload (content scripts only join a page on navigation). Starting the picker reloads the tab for you when it has to.

## Files and maintenance

Default boosts folder: `~/.config/ardia/boosts/`. Change it in the panel's **Folder** section — point it at a git checkout if you want versioned boosts. Layout:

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

## Troubleshooting

- **Boost didn't apply**: check the boost is On, “All off” is off, and the pattern matches the tab (subdomains toggle). For JS, reload the tab.
- **Picker didn't appear**: it starts after the tab reloads; if the page is not http/https it can't run. Esc or Done ends it; it also times out after 3 minutes.
- **Colors look off / fixed headers shifted**: hue/invert use CSS filters on `html`, which can affect fixed-position elements on some sites. Lower the effect or use tint + rules instead.
- **Plugin Inspector** (`⌥⇧⌘P`) shows registered styles/scripts, bridge clients, and console errors. Safe Mode (`⌘⌥⇧R`) pauses all plugins if anything misbehaves.
- **Panel shows a folder problem**: a `boost.json` with no valid pattern is skipped and reported; fix the pattern in the file or the panel.

## Development

```
node --test test/*.test.ts   # unit tests: CSS generation, patterns, engine
bun build src/main.ts src/panel.tsx --external 'ardia/*' --outdir /tmp/boosts-build   # the tests don't compile panel.tsx
ardia plugins check .                                  # manifest check
```

Source layout: `src/boosts.ts` (pure logic), `src/engine.ts` (file-backed engine, host-injected), `src/host.ts` (Ardia host adapter), `src/picker.ts` (in-page element picker), `src/panel.tsx` (panel UI), `src/slider.ts` (slider maths), `src/main.ts` (commands + bridge). Ardia hot-reloads the plugin when you save files in its folder.
