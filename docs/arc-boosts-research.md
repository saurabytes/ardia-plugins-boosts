# Arc Boosts — feature research (2026-12-16)

Researched to build the Ardia Boosts plugin (`boosts/` in this folder). Primary source: Arc Help Center article "Boosts: Customize Any Website" (resources.arc.net, crawled 2026-09-29). Editor-level detail from the AllThings.How guide (2023-10-25), TechCrunch/Engadget Boosts 2.0 coverage (2023-05-25), the den Arc feature inventory (2026-09-27, built from Arc's help center), and 2026 Arc-clone documentation (myArc, OpenArch, Cra) that reimplemented Boosts from captured Arc behavior.

## What a Boost is

- A per-site customization bundle: one domain per Boost (subdomains included), applied on every visit, across all Profiles/Spaces. Multiple Boosts can exist for one site and toggle independently.
- Boosts 1.0 (July 2022) was code-first: CSS/HTML/JS like a mini extension. Boosts 2.0 (May 2023) added the no-code editor: colors, fonts, Zap.
- Entry points: Site Control Center paintbrush in the URL bar, "+" → New Boost, Cmd-T "New Boost", right-click tab → "Boost this site" / "Customize Page…". Library → Boosts lists them with favicons; hover for the on/off switch, right-click to rename/delete. A global kill switch lives in Settings → Advanced. A paintbrush icon in the URL bar toggles the applied Boost (greyed when off).

## The editor (Boosts 2.0)

- **Color wheel**: two dots (background + paired shade) dragged on a hue/saturation grid; Arc derives the palette. Two colors can form a gradient. Implementation behaves like a hue rotation of the page palette; photos/videos keep their colors.
- **Invert lightness** (lightbulb): dark-mode toggle.
- **Advanced color controls**: Contrast, Brightness, Original Saturation sliders. **Reset to original colors** restores the site palette.
- **Font selector**: preset fonts applied to all page text. Arc's list (via clone docs): Helvetica Neue, Avenir Next, Futura, Georgia, Iowan Old Style, Charter, Menlo, Comic Sans MS. Code and icons keep theirs.
- **Size**: 90%–150% page size, cycled by clicking.
- **Case**: lowercase / UPPERCASE / Capitalized text transforms.
- **Zap** (lightning bolt): click highlighted elements to remove them. "Zap This" removes one element; "Zap All Related Elements" is a slider that widens the match (same class → broader), previewing highlighted matches with a count. A zap shelf ([\] icons) restores zapped elements individually. Known quirk: a zap can hit the same element reused on other pages of the site.
- **Code** (brackets): widens the panel with a CSS/JS switch. Under the code: an **eyedropper selector picker** (click an element, get its selectors), a **DevTools hammer**, and for JS a **Refresh this Page** button (JS runs once per load; CSS is live). Every change previews on the page at once, in every open tab of the site.
- **Boost menu**: Rename this Boost…, Reset all Edits, Delete this Boost, All Boosts…, and **Shuffle** (dice) which randomizes background/text/accent colors and font.
- Editor geometry (Arc 1.172.1 capture, Nov 2026): 183×588pt floating panel; Code widens it to 480pt.

## Code Boosts and CSS specifics

- Custom CSS is injected as a stylesheet; `!important` is often needed to win against site styles. Custom JS runs like an unpacked extension's content script (isolated world — no access to page variables).
- Arc exposes its theme colors to pages as CSS custom properties (`--arc-*`, documented at arc.net/colors.html) so Boost CSS can reference the user's Arc palette.
- Sharing: CSS Boosts were shareable via permalink + a curated Boosts Gallery ("Get Boost"); JS Boosts were never shareable for security. **Boost sharing was removed entirely after the Sept 2024 security issue**; the legacy builder was deprecated Oct 2024 (legacy Boosts still run as extensions but can't be edited).

## Storage and migration

- Code Boosts are stored on macOS as unpacked Chrome extensions: `~/Library/Application Support/Arc/boosts/<boost-id>/` with `manifest.json` (`name`, `content_scripts[].matches/css/js`), `styles.css`, and a script file.
- Boosts made only with the simple editor (zap/font/color/zoom) live in Arc's Firestore sync database (`~/Library/Application Support/firestore/Arc`), not in files — they don't convert automatically. Arc color palettes, `--arc-*` variables, and simple-editor zaps are not plain CSS/JS.
- **Arc stops working December 22, 2026** (maintenance mode since May 2025; Atlassian owns The Browser Company). Boosts do not migrate to Dia. File-based code Boosts remain readable on disk after shutdown.

## How the Ardia plugin maps to Arc

| Arc Boosts | Ardia Boosts plugin |
| --- | --- |
| Color wheel + paired shade | Tint swatches/hex + auto readable text color |
| Invert lightness | Invert toggle (CSS filter, media counter-filtered) |
| Contrast/Brightness/Saturation | Steppers composing one `html` filter chain |
| Hue rotation | Hue rotate stepper (−180°…180°) |
| Font selector | Same font list as CSS stacks |
| Size 90–150% | Size stepper (CSS `zoom`) |
| Case toggle | text-transform pills |
| Zap This / Zap All Related | Picker with specific + related selectors, "All ×N" toggle, zap shelf with Restore |
| Eyedropper selector picker | Style-element picker returning id/path/class candidates |
| Code CSS/JS editors | `styles.css` / `script.js` files + panel paste/copy + preset blocks |
| Rename / Reset all Edits / Delete / Shuffle | Same actions in the panel |
| Library list + kill switch | Panel list with search, favicons, badges + "All off" switch |
| `~/Library/Application Support/Arc/boosts/` | `~/.config/ardia/boosts/` (configurable, git-friendly) + one-click Arc import |
| `--arc-*` variables | `--boost-tint` / `--boost-accent` variables |
| Boost Gallery / sharing | Removed in Arc (2024); plugin uses file folders you can share via git |

Deliberate differences: the plugin adds per-element CSS **rules** (selector + declarations) beyond Arc's zap-only picker, CSS preset blocks, per-boost Ardia-chrome tinting, and MAIN-world JS as an option. Arc's two-dot gradient wheel is approximated by tint + hue/filter controls (Ardia has no native page-recolor API; CSS filters are the mechanism, with a fixed-position caveat on some sites).
