// Real Ardia host adapter: binds the engine's Host interface to Ardia's
// manifest-3 host modules.
//
// Verified against Ardia source (ardia-browser/ardia, excerpts in
// ../research/):
// - ardia/fs watch/unwatch + changed events, remove(path, {recursive})
//   (crates/ardia-app/src/plugins/v3/host/fs.rs).
// - ardia/tabs open(url, options?) -> tab id | null, active/list
//   (crates/ardia-app/src/plugins/v3/host/browser.rs).
// - ardia/widgets Markdown { source: string }, 256 KiB cap
//   (shell_widgets.rs MAX_MARKDOWN_BYTES).

import { get, set } from "ardia/storage";
import { active, list as listTabsHost, open } from "ardia/tabs";
import { notify, registerDock, unregister } from "ardia/chrome";
import { changed, exists, mkdir, paths, readDir, readText, remove, unwatch, watch, writeText } from "ardia/fs";
import { spawn } from "ardia/process";
import type { Host, TabLike } from "./engine.ts";

const watchCallbacks = new Map<number, (path: string) => void>();
let watchWired = false;

function wireWatchEvents(): void {
  if (watchWired) return;
  watchWired = true;
  changed.on((event: { id: number; path: string; kind: string }) => {
    const callback = watchCallbacks.get(event.id);
    if (callback) callback(event.path);
  });
}

function toTab(tab: { id: string; url: string; title: string; favicon?: string | null } | null): TabLike | null {
  if (!tab) return null;
  return { id: tab.id, url: tab.url, title: tab.title, favicon: tab.favicon ?? null };
}

export const realHost: Host = {
  storageGet: (key) => get(key),
  storageSet: (key, value) => set(key, value),
  paths: () => paths(),
  readDir: (path) => readDir(path),
  readText: (path) => readText(path),
  writeText: (path, text) => writeText(path, text),
  mkdir: (path) => mkdir(path),
  remove: (path) => remove(path, { recursive: true }),
  exists: (path) => exists(path),
  watch: async (path, onChange) => {
    wireWatchEvents();
    const id = await watch(path);
    watchCallbacks.set(id, onChange);
    return id;
  },
  unwatch: (id) => {
    watchCallbacks.delete(id);
    unwatch(id);
  },
  openPath: async (path) => {
    await spawn("open", [path], {});
  },
  activeTab: () => toTab(active()),
  listTabs: () => listTabsHost().map((tab) => toTab(tab)).filter((tab): tab is TabLike => tab !== null),
  openTab: async (url) => {
    await open(url);
  },
  notify: (title, body) => notify(title, body),
  registerDock: (options) => registerDock(options),
  unregisterMount: (handle) => unregister(handle),
};
