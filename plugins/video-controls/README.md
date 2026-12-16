# Video Controls

Control HTML5 video on the current page from a dock panel: play/pause, seek ±10s, playback speed (remembered per site), volume, loop, and picture-in-picture. Built for watch sessions like YouTube, where the useful controls are speed and skip.

## Install

1. Copy this folder to `~/.config/ardia/plugins/video-controls`.
2. In Ardia, open **Settings → Plugins** and enable **Video Controls**.
3. Open a video page and press **⌘⇧V** (or run “Video Controls: Toggle Panel” from the command bar).

First use on a tab that's already open needs **one reload** — Ardia page scripts only start on navigation. The panel says so and offers a “Reload tab once” button. After that, controls connect automatically on every navigation to that site.

## Usage

- **Now playing** — site, title, progress bar with elapsed/total, Play/Pause, −10s/+10s, mute.
- **Speed** — segmented control: 0.5×, 0.75×, 1×, 1.25×, 1.5×, 1.75×, 2×, 2.5×, 3×. Some players (YouTube included) reset the rate on their own; the controller re-asserts your chosen speed when that happens.
- **Volume** — steppers in 10% increments; raising the volume un-mutes.
- **Loop** — replays the video when it ends.
- **Picture-in-picture** — best effort (see Limits). The PiP badge appears when it's active; press again to exit.
- **Speed memory** — your last speed per site is remembered and auto-applied to new videos on that site. Setting 1× clears that site's memory. Toggle it off, or forget individual sites, in the panel's Speed memory section.

If a page has several videos (or embeds), the panel controls the primary one: a playing video wins, then the largest on screen. Embedded players in iframes (e.g. a YouTube embed) work — the controller runs in every frame and the panel targets the right frame.

## Shortcuts

| Shortcut | Action |
|---|---|
| ⌘⇧V | Toggle the Video Controls panel |

Everything else is command-bar only, on purpose: binding play/seek/speed to keys would hijack shortcuts the page itself uses (YouTube's space bar, arrow keys, and number keys). The commands are:

| Command | Action |
|---|---|
| Video Controls: Toggle Panel | Open/close the dock panel (⌘⇧V) |
| Video Controls: Toggle Play/Pause | Play or pause the primary video |
| Video Controls: Speed Up / Speed Down | Move one step on the speed ladder |
| Video Controls: Seek Back 10s / Seek Forward 10s | Jump ∓10 seconds |
| Video Controls: Toggle Mute | Mute/unmute |

## Limits

- **Reload once per already-open tab.** Runtime page scripts apply on navigation only. New navigations to a site you've used before connect automatically; a tab that was open before the plugin first registered that site needs one reload. The panel detects this (“waiting” state) and offers the reload.
- **Picture-in-picture is best effort.** The PiP API wants the page's own (MAIN) world plus user activation, so the plugin ships a tiny MAIN-world helper that the isolated controller signals via a DOM event, with a direct isolated-world attempt as fallback. Some players and DRM-protected videos refuse PiP outright; the panel reports the request honestly and the PiP badge only shows when PiP is actually active.
- **DRM and canvas players.** Videos rendered through DRM (Widevine) or drawn to canvas instead of a `<video>` element may not be controllable — speed/seek can be ignored by the player, and canvas players expose no `<video>` to control at all. Plain HTML5 players (YouTube, Vimeo embeds, news sites) work.
- **Autoplay policies.** Play is requested from the page context; browsers can still block unmuted autoplay in some states. Pressing Play in the panel counts as a user gesture through the plugin, but a player that insists on its own click will need one click on the video itself.
- **Live streams** have no duration: progress shows “live”, seek-back still works within the DVR window where the player allows it, and the progress bar stays at 0.
- **Per-site scope.** The controller registers for the active tab's site (subdomains included) and follows tab switches; it does not run on sites you haven't opened the panel or a command on.

## Development

Pure logic (`src/video.ts`) has no host imports; the engine (`src/engine.ts`) talks to Ardia only through an injected `Host` interface (`src/host.ts` is the real adapter), so everything is testable with a fake host.

```sh
node --test test/*.test.ts
bun build src/main.ts src/panel.tsx --external 'ardia/*'
```

Plugin Inspector: ⌥⇧⌘P.
