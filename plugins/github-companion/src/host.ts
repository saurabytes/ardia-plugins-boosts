// Real Ardia host adapter: binds the engine's Host interface to Ardia's
// manifest-3 host modules.
//
// Verified against Ardia source (ardia-browser/ardia):
// - ardia/net fetch(url, init) -> { status, headers, body } when not
//   streaming (crates/ardia-app/src/plugins/v3/host/net.rs).
// - ardia/secrets get/set/remove/keys in the system keychain
//   (crates/ardia-app/src/plugins/v3/host/secrets.rs).
// - ardia/tabs open(url, options?) -> tab id | null
//   (crates/ardia-app/src/plugins/v3/host/browser.rs).

import { fetch } from "ardia/net";
import { get as secretGet, remove as secretRemove, set as secretSet } from "ardia/secrets";
import { get as storageGet, set as storageSet } from "ardia/storage";
import { notify, registerDock, unregister } from "ardia/chrome";
import { open } from "ardia/tabs";
import type { Host } from "./engine.ts";

export const realHost: Host = {
  fetch: async (url, headers) => {
    const result = await fetch(url, { method: "GET", headers, timeoutMs: 20000 });
    return { status: result.status, headers: result.headers ?? {}, body: result.body ?? "" };
  },
  secretGet: (key) => secretGet(key),
  secretSet: (key, value) => secretSet(key, value),
  secretRemove: (key) => secretRemove(key),
  storageGet: (key) => storageGet(key),
  storageSet: (key, value) => storageSet(key, value),
  registerDock: (options) => registerDock(options),
  unregisterMount: (handle) => unregister(handle),
  openTab: async (url) => {
    await open(url);
  },
  notify: (title, body) => notify(title, body),
};
