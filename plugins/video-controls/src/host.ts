// Real Ardia host adapter: binds the engine's Host interface to Ardia's
// manifest-3 host modules (same wiring as Clipper's host adapter).

import { get, set } from "ardia/storage";
import { registerScript, unregisterScript } from "ardia/scripts";
import { active } from "ardia/tabs";
import { call } from "ardia/browser";
import { broadcast } from "ardia/extensions";
import { notify, registerDock, unregister } from "ardia/chrome";
import type { Host, TabLike } from "./engine.ts";

function toTab(tab: { id: string; url: string; title: string; favicon?: string | null } | null): TabLike | null {
  if (!tab) return null;
  return { id: tab.id, url: tab.url, title: tab.title, favicon: tab.favicon ?? null };
}

export const realHost: Host = {
  storageGet: (key) => get(key),
  storageSet: (key, value) => set(key, value),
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
