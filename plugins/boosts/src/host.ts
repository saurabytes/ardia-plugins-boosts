// Real Ardia host adapter: binds the engine's Host interface to Ardia's
// manifest-3 host modules.

import { get, set } from "ardia/storage";
import { list as listScripts, registerScript, registerStyle, unregisterScript, unregisterStyle, updateStyle } from "ardia/scripts";
import { applyForSite } from "ardia/theme";
import { active, close as closeTabHost, list as listTabsHost, open as openTabHost } from "ardia/tabs";
import { call } from "ardia/browser";
import { broadcast, changed as scriptsChanged } from "ardia/extensions";
import { notify, registerDock, registerSlot, unregister } from "ardia/chrome";
import { changed, exists, mkdir, paths, readDir, readText, remove, unwatch, watch, writeText } from "ardia/fs";
import { spawn } from "ardia/process";
import type { Host, TabLike } from "./engine.ts";

const scriptsReadyListeners = new Set<() => void>();
let scriptsReadyWired = false;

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
  tab: {
    id: string;
    windowId?: string;
    profile?: string;
    url: string;
    title: string;
    favicon?: string | null;
    active?: boolean;
    lastActiveAt?: number;
  } | null,
): TabLike | null {
  if (!tab) return null;
  return {
    id: tab.id,
    windowId: tab.windowId,
    profile: tab.profile,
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
  onScriptsReady: (listener) => {
    if (!scriptsReadyWired) {
      scriptsReadyWired = true;
      scriptsChanged.on(() => {
        for (const ready of [...scriptsReadyListeners]) ready();
      });
    }
    scriptsReadyListeners.add(listener);
    return () => {
      scriptsReadyListeners.delete(listener);
    };
  },
  listRegistrations: () => listScripts(),
  applyForSite: (site, spec) => applyForSite(site, spec),
  activeTab: () => toTab(active()),
  listTabs: () =>
    ((listTabsHost() ?? []) as {
      id: string;
      windowId?: string;
      profile?: string;
      url: string;
      title: string;
      favicon?: string | null;
      active?: boolean;
      lastActiveAt?: number;
    }[])
      .map((tab) => toTab(tab))
      .filter((tab): tab is TabLike => tab !== null),
  reloadTab: async (tabId) => {
    await call("tabs.reload", { tab: tabId });
  },
  newTab: async (options) => {
    const tabId = (await openTabHost(options.url, {
      windowId: options.window,
      profile: options.profile,
      background: options.background ?? true,
    })) as string | null;
    if (!tabId) throw new Error("Could not open Boosts tab.");
    return { tabId, windowId: options.window ?? "" };
  },
  listSplits: async (windowId) => {
    const res = (await call("splits.list", windowId ? { window: windowId } : {})) as {
      id: string;
      window: string;
      tabs: string[];
      orientation?: "horizontal" | "vertical";
      panes?: { tab: string; size: number }[];
    }[];
    if (!Array.isArray(res)) return [];
    return res.map((split) => {
      const tabs = Array.isArray(split.tabs) ? split.tabs : [];
      const panes = Array.isArray(split.panes) ? split.panes : [];
      return {
        id: split.id,
        windowId: split.window,
        tabs,
        orientation: split.orientation,
        sizes: tabs.map((tab) => panes.find((pane) => pane.tab === tab)?.size ?? 0),
      };
    });
  },
  createSplit: async (tabs, orientation = "horizontal") => {
    const res = (await call("splits.create", { tabs, orientation })) as { id: string; window: string; tabs: string[] };
    return { id: res.id, windowId: res.window, tabs: Array.isArray(res.tabs) ? res.tabs : tabs };
  },
  resizeSplit: async (splitId, sizes) => {
    await call("splits.resize", { split: splitId, sizes });
  },
  removeSplitTab: async (tabId) => {
    await call("splits.removeTab", { tab: tabId });
  },
  separateSplit: async (splitId) => {
    await call("splits.separate", { split: splitId });
  },
  openWindow: async (url) => {
    try {
      const res = (await call("littleArdia.open", { url })) as { id?: string; activeTab?: string };
      return { windowId: res?.id ?? "", tabId: res?.activeTab ?? "", little: true };
    } catch {
      const res = (await call("windows.create", { url })) as { id?: string; activeTab?: string };
      return { windowId: res?.id ?? "", tabId: res?.activeTab ?? "", little: false };
    }
  },
  closeWindow: async (windowId, little) => {
    await call(little ? "littleArdia.close" : "windows.close", { window: windowId });
  },
  windowExists: async (windowId) => {
    try {
      await call("windows.get", { window: windowId });
      return true;
    } catch {
      return false;
    }
  },
  focusTab: async (tabId) => {
    await call("tabs.focus", { tab: tabId });
  },
  closeTab: async (tabId) => {
    await closeTabHost(tabId);
  },
  broadcast: (topic, payload) => broadcast(topic, payload),
  notify: (title, body) => notify(title, body),
  registerSlot: (options) => registerSlot(options),
  ardiaVersion: async () => {
    // Ardia's own "status" call is closed to plugins.
    const status = (await call("features.status", {})) as { updates?: { version?: unknown } } | null;
    const version = status?.updates?.version;
    return typeof version === "string" ? version : "";
  },
  registerDock: (options) => registerDock(options),
  unregisterMount: (handle) => unregister(handle),
};
