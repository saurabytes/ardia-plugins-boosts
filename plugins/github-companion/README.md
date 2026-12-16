# GitHub Companion

An [Ardia](https://ardia.dev) plugin (manifest 3) that keeps your GitHub pull-request state in a dock: your open PRs, PRs waiting on your review, and a check-status dot per PR (green passing, red failing, amber running, gray none). Refreshes every 5 minutes; click a row to open the PR in a tab.

## Install

1. Copy this folder to `~/.config/ardia/plugins/github-companion/`.
2. In Ardia, open **Settings › Plugins** and turn **GitHub Companion** on.
3. The dock opens on the right. Reopen it any time with **⇧⌘G** or the “GitHub Companion: Toggle Panel” command. The **Close** button hides it (Ardia's dock rails have no built-in close gesture, so the plugin registers its dock at runtime).

## Token setup

GitHub Companion reads the GitHub REST API with a personal access token:

1. On GitHub: **Settings › Developer settings › Fine-grained tokens › Generate new token**.
2. Repository access: the repos you watch (or all repositories, read-only).
3. Permissions (read-only): **Pull requests**, **Checks**, **Contents**, plus **Metadata** (mandatory).
4. Paste the token into the panel's Token field and press Enter.

The token is stored in the macOS keychain via Ardia's `ardia/secrets` (under `v3.github-companion`) — never in plugin storage or files. The panel never displays it back; **Remove** deletes it from the keychain. The plugin only ever sends it to `api.github.com` as a Bearer header.

## Usage

- **My PRs** — open PRs you authored (GitHub search), failing checks first.
- **Review requested** — open PRs requesting your review, including repos outside the watched list.
- **Refresh** — manual refresh; the panel also polls every 5 minutes and shows the last update time.
- **Watched repos** — comma-separated `owner/repo` list. Watched repos supply head commits for check status (search results don't carry them); PRs outside the list get one detail lookup each. Defaults: `saurabytes/design-system`, `saurabytes/ardia-plugins-boosts`, `saurabytes/amazon-monarch-matcher`, `saurabytes/musing`. Up to 12 repos; check status is fetched for up to 20 PRs per refresh.
- Drafts carry a **Draft** badge. Ages are time since the PR last updated.

Errors are surfaced in the panel: a rejected token (401), a rate limit (with the reset time), or a repo the token cannot read (403).

## How it works

- `src/github.ts` — pure logic: search/pull/check-run response mapping, check rollup, watched-repo parsing, age formatting, error classification. Unit-tested with fixture JSON.
- `src/engine.ts` — fetch orchestration over an injected host (5-minute poll, error states, panel lifecycle). Data flow per refresh: `GET /user` (login, once) → search for authored + review-requested PRs → per-repo open-pull lists for head shas → PR detail only for PRs outside watched repos → check-runs rollup per PR.
- `src/host.ts` — binds the engine to `ardia/net` (streaming-capable `fetch`, used non-streaming), `ardia/secrets`, `ardia/storage`, `ardia/chrome`, and `ardia/tabs`.
- `src/panel.tsx` — the dock UI.

## Development

```sh
node --test test/github.test.ts test/engine.test.ts
bun build src/main.ts src/panel.tsx --external 'ardia/*'
```

Requires a manifest-3 Ardia. The plugin declares `net: ["api.github.com"]`, `secrets`, `storage`, `tabs`, `chrome`, and `shortcuts` capabilities.
