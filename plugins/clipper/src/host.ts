// Real Ardia host adapter: binds the engine's Host interface to Ardia's
// manifest-3 host modules.

import { get, set } from "ardia/storage";
import { registerScript, unregisterScript } from "ardia/scripts";
import { active } from "ardia/tabs";
import { call } from "ardia/browser";
import { broadcast } from "ardia/extensions";
import { notify, registerDock, unregister } from "ardia/chrome";
import { exists, mkdir, paths, readDir, readText, writeText } from "ardia/fs";
import { spawn } from "ardia/process";
import type { Host, TabLike } from "./engine.ts";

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
  exists: (path) => exists(path),
  openPath: async (path) => {
    await spawn("open", [path], {});
  },
  registerScript: (script) => registerScript(script),
  unregisterScript: (id) => unregisterScript(id),
  activeTab: () => toTab(active()),
  reloadTab: async (tabId) => {
    await call("tabs.reload", { tab: tabId });
  },
  broadcast: (topic, payload) => broadcast(topic, payload),
  notify: (title, body) => notify(title, body),
  registerDock: (options) => registerDock(options),
  unregisterMount: (handle) => unregister(handle),
};
