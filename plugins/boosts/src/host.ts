// Real Ardia host adapter: binds the engine's Host interface to Ardia's
// manifest-3 host modules.

import { get, set } from "ardia/storage";
import { list as listScripts, registerScript, registerStyle, unregisterScript, unregisterStyle, updateStyle } from "ardia/scripts";
import { applyForSite } from "ardia/theme";
import { active, list as listTabsHost } from "ardia/tabs";
import { call } from "ardia/browser";
import { broadcast } from "ardia/extensions";
import { notify, registerDock, registerSlot, unregister } from "ardia/chrome";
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

function toTab(
  tab: { id: string; windowId?: string; url: string; title: string; favicon?: string | null; active?: boolean; lastActiveAt?: number } | null,
): TabLike | null {
  if (!tab) return null;
  return {
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    title: tab.title,
    favicon: tab.favicon ?? null,
    active: tab.active,
    lastActiveAt: tab.lastActiveAt,
  };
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
    const result = (await spawn("open", [path], {})) as
      | number
      | { exitCode?: number; code?: number; status?: number; stderr?: string }
      | null
      | undefined;
    const exit =
      typeof result === "number"
        ? result
        : typeof result?.exitCode === "number"
          ? result.exitCode
          : typeof result?.code === "number"
            ? result.code
            : typeof result?.status === "number"
              ? result.status
              : 0;
    if (exit !== 0) {
      const detail = typeof result === "object" && result?.stderr ? `: ${String(result.stderr).trim()}` : "";
      throw new Error(`Could not open ${path} (exit ${exit})${detail}`);
    }
  },
  registerStyle: (style) => registerStyle(style),
  updateStyle: (id, css) => updateStyle(id, css),
  unregisterStyle: (id) => unregisterStyle(id),
  registerScript: (script) => registerScript(script),
  unregisterScript: (id) => unregisterScript(id),
  listRegistrations: () => listScripts(),
  applyForSite: (site, spec) => applyForSite(site, spec),
  activeTab: () => toTab(active()),
  listTabs: () =>
    ((listTabsHost() ?? []) as { id: string; windowId?: string; url: string; title: string; favicon?: string | null; active?: boolean; lastActiveAt?: number }[])
      .map((tab) => toTab(tab))
      .filter((tab): tab is TabLike => tab !== null),
  reloadTab: async (tabId) => {
    await call("tabs.reload", { tab: tabId });
  },
  openWindow: async (url) => {
    await call("open_window", { urls: [url] });
  },
  focusTab: async (tabId) => {
    await call("tabs.focus", { tab: tabId });
  },
  closeTab: async (tabId) => {
    await call("close_tab", { tab: tabId });
  },
  broadcast: (topic, payload) => broadcast(topic, payload),
  notify: (title, body) => notify(title, body),
  registerDock: (options) => registerDock(options),
  registerSlot: (options) => registerSlot(options),
  unregisterMount: (handle) => unregister(handle),
};
