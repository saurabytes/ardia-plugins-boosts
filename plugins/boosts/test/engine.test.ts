import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, keepsWrappedPage, type Host, type ScriptRegistration, type SplitLike, type StyleRegistration, type TabLike } from "../src/engine.ts";

function fakeHost() {
  const files = new Map<string, string>();
  const dirs = new Set<string>(["/cfg", "/home"]);
  // Most panel tests cover the split style; the dock tests clear this.
  const storage = new Map<string, unknown>([["boosts.settings.v1", { panel: "split" }]]);
  const styles = new Map<string, StyleRegistration>();
  const scripts = new Map<string, ScriptRegistration>();
  const siteThemes = new Map<string, unknown>();
  const reloads: string[] = [];
  const broadcasts: { topic: string; payload: unknown }[] = [];
  const watched = new Map<number, { path: string; onChange: (path: string) => void }>();
  const styleUpdates: { id: string; css: string }[] = [];
  const slots = new Map<number, { slot: string; key?: string; mode?: string; view: string; export?: string; props?: unknown }>();
  const splits = new Map<string, SplitLike & { sizes?: number[] }>();
  const docks = new Map<number, { id: string; edge: string; props?: unknown }>();
  const openedWindows: string[] = [];
  const focusedTabs: string[] = [];
  const closedTabs: string[] = [];
  // Page scripts that would hear a broadcast; none unless a test says so.
  const page = { connected: 0 };
  let nextHandle = 100;
  let nextWatch = 1;
  let nextTabId = 10;
  let nextSplitId = 1;
  let activeTabIndex = 0;
  const tabs: TabLike[] = [
    { id: "tab-1", windowId: "win-1", profile: "default", url: "https://www.wikipedia.org/wiki/Boost", title: "Boost", favicon: null, active: true },
    { id: "tab-2", windowId: "win-1", profile: "default", url: "https://example.com/", title: "Example", favicon: null, active: false },
  ];

  const host: Host = {
    storageGet: async (key) => storage.get(key) ?? null,
    storageSet: async (key, value) => {
      storage.set(key, value);
    },
    paths: () => ({ storageDir: "/storage", pluginDir: "/plugin", homeDir: "/home", configDir: "/cfg" }),
    readDir: async (path) => {
      const prefix = `${path.replace(/\/$/, "")}/`;
      const names = new Map<string, string>();
      for (const file of files.keys()) {
        if (!file.startsWith(prefix)) continue;
        const rest = file.slice(prefix.length);
        const [first, ...more] = rest.split("/");
        names.set(first, more.length > 0 ? "directory" : "file");
      }
      for (const dir of dirs) {
        if (dir.startsWith(prefix)) {
          const first = dir.slice(prefix.length).split("/")[0];
          if (first) names.set(first, "directory");
        }
      }
      return [...names.entries()].map(([name, kind]) => ({ name, kind }));
    },
    readText: async (path) => {
      const value = files.get(path);
      if (value === undefined) throw new Error(`no such file: ${path}`);
      return value;
    },
    writeText: async (path, text) => {
      files.set(path, text);
    },
    mkdir: async (path) => {
      dirs.add(path);
    },
    remove: async (path) => {
      for (const file of [...files.keys()]) {
        if (file === path || file.startsWith(`${path}/`)) files.delete(file);
      }
      dirs.delete(path);
    },
    exists: async (path) => files.has(path) || dirs.has(path),
    watch: async (path, onChange) => {
      const id = nextWatch++;
      watched.set(id, { path, onChange });
      return id;
    },
    unwatch: (id) => {
      watched.delete(id);
    },
    openPath: async () => {},
    registerStyle: (style) => {
      styles.set(style.id, style);
      return style.id;
    },
    updateStyle: (id, css) => {
      const existing = styles.get(id);
      if (!existing) throw new Error(`there's no style ${id}`);
      styles.set(id, { ...existing, css });
      styleUpdates.push({ id, css });
    },
    unregisterStyle: (id) => styles.delete(id),
    registerScript: (script) => {
      scripts.set(script.id, script);
      return script.id;
    },
    unregisterScript: (id) => scripts.delete(id),
    listRegistrations: () => ({
      scripts: [...scripts.keys()].map((id) => ({ id })),
      styles: [...styles.keys()].map((id) => ({ id })),
    }),
    applyForSite: (site, spec) => {
      if (spec === null) siteThemes.delete(site);
      else siteThemes.set(site, spec);
      return true;
    },
    activeTab: () => tabs[activeTabIndex] ?? null,
    listTabs: () => tabs,
    reloadTab: async (tabId) => {
      reloads.push(tabId);
    },
    newTab: async (options) => {
      const id = `tab-boost-${nextTabId++}`;
      const windowId = options.window ?? tabs[activeTabIndex]?.windowId ?? "win-1";
      tabs.push({
        id,
        windowId,
        profile: options.profile ?? "default",
        url: options.url,
        title: "Boosts",
        favicon: null,
        active: !options.background,
      });
      if (!options.background) activeTabIndex = tabs.length - 1;
      return { tabId: id, windowId };
    },
    listSplits: async (windowId) =>
      [...splits.values()]
        .filter((s) => !windowId || s.windowId === windowId)
        .map((s) => ({ id: s.id, windowId: s.windowId, tabs: [...s.tabs] })),
    createSplit: async (paneTabs) => {
      if (paneTabs.length < 2 || paneTabs.length > 3) throw new Error("split needs 2 to 3 tabs");
      const first = tabs.find((t) => t.id === paneTabs[0]);
      if (!first) throw new Error("missing tab");
      for (const tabId of paneTabs) {
        for (const existing of splits.values()) {
          if (existing.tabs.includes(tabId)) throw new Error(`Tab ${tabId} is already in split ${existing.id}.`);
        }
      }
      const id = `split-${nextSplitId++}`;
      const entry = { id, windowId: first.windowId ?? "win-1", tabs: [...paneTabs] };
      splits.set(id, entry);
      return { id, windowId: entry.windowId, tabs: [...entry.tabs] };
    },
    resizeSplit: async (splitId, sizes) => {
      const entry = splits.get(splitId);
      if (entry) entry.sizes = [...sizes];
    },
    removeSplitTab: async (tabId) => {
      for (const [id, entry] of splits.entries()) {
        if (entry.tabs.includes(tabId)) {
          entry.tabs = entry.tabs.filter((t) => t !== tabId);
          if (entry.tabs.length < 2) splits.delete(id);
        }
      }
    },
    separateSplit: async (splitId) => {
      splits.delete(splitId);
    },
    openWindow: async (url) => {
      openedWindows.push(url);
      const id = `tab-pop-${nextTabId++}`;
      const windowId = `win-pop-${nextTabId}`;
      tabs.push({ id, windowId, profile: "default", url, title: "Boosts", favicon: null, active: true });
      activeTabIndex = tabs.length - 1;
      return { windowId, tabId: id, little: true };
    },
    closeWindow: async (windowId) => {
      const idx = tabs.findIndex((t) => t.windowId === windowId);
      if (idx >= 0) {
        closedTabs.push(tabs[idx].id);
        tabs.splice(idx, 1);
        if (activeTabIndex >= tabs.length) activeTabIndex = Math.max(0, tabs.length - 1);
      }
    },
    focusTab: async (tabId) => {
      focusedTabs.push(tabId);
      const idx = tabs.findIndex((t) => t.id === tabId);
      if (idx >= 0) activeTabIndex = idx;
    },
    closeTab: async (tabId) => {
      closedTabs.push(tabId);
      for (const [id, entry] of splits.entries()) {
        if (entry.tabs.includes(tabId)) {
          entry.tabs = entry.tabs.filter((t) => t !== tabId);
          if (entry.tabs.length < 2) splits.delete(id);
        }
      }
      const idx = tabs.findIndex((t) => t.id === tabId);
      if (idx >= 0) {
        tabs.splice(idx, 1);
        if (activeTabIndex >= tabs.length) activeTabIndex = Math.max(0, tabs.length - 1);
      }
    },
    broadcast: (topic, payload) => {
      broadcasts.push({ topic, payload });
      return page.connected;
    },
    notify: async () => {},
    registerSlot: async (options) => {
      slots.set(nextHandle, options);
      return nextHandle++;
    },
    registerDock: async (options) => {
      // Like Ardia: one panel per id, the newest registration wins.
      for (const [handle, dock] of docks) if (dock.id === options.id) docks.delete(handle);
      docks.set(nextHandle, options);
      return nextHandle++;
    },
    unregisterMount: async (handle) => slots.delete(handle) || docks.delete(handle),
  };

  return {
    host,
    files,
    dirs,
    storage,
    styles,
    scripts,
    siteThemes,
    reloads,
    broadcasts,
    slots,
    docks,
    splits,
    openedWindows,
    focusedTabs,
    closedTabs,
    watched,
    page,
    styleUpdates,
    tabs,
    setActiveTabIndex: (index: number) => {
      activeTabIndex = index;
    },
  };
}

const boostScripts = (fake: ReturnType<typeof fakeHost>) => [...fake.scripts.keys()].filter((id) => id.startsWith("boost-"));
const resident = "boosts-resident-0";

// Without a resident picker a pick registers its own, as past the pattern cap.
function noResident(fake: ReturnType<typeof fakeHost>): void {
  const register = fake.host.registerScript;
  fake.host.registerScript = (script) => {
    if (script.id.startsWith("boosts-resident-")) throw new Error("no room");
    return register(script);
  };
}

test("init seeds disabled examples and registers nothing for them", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  const result = await engine.init();
  assert.equal(result.boosts.length, 2);
  assert.equal(fake.styles.size, 0);
  assert.equal(fake.scripts.size, 0);
  assert.ok(fake.files.has("/cfg/boosts/example-wikipedia-reading/boost.json"));
  assert.ok(fake.files.has("/cfg/boosts/example-wikipedia-reading/styles.css"));
});

test("enabling a boost registers style, script, and chrome tint; disabling removes them", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  const enabled = await engine.upsert({
    ...boost,
    tint: "#f7f1e3",
    tintChrome: true,
    js: "console.log('boosted');",
  });
  assert.deepEqual(enabled.errors, []);
  assert.equal(fake.styles.size, 1);
  assert.equal(boostScripts(fake).length, 1);
  assert.ok(fake.siteThemes.has("*.wikipedia.org"));

  await engine.upsert({ ...enabled.boost, enabled: false });
  assert.equal(fake.styles.size, 0);
  assert.equal(fake.scripts.size, 0);
  assert.equal(fake.siteThemes.size, 0);
});

test("toggleForUrl creates then toggles the site boost", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const created = await engine.toggleForUrl("https://example.com/page");
  assert.equal(created.enabled, true);
  const toggled = await engine.toggleForUrl("https://example.com/other");
  assert.equal(toggled.id, created.id);
  assert.equal(toggled.enabled, false);
});

test("external file edits flow back through refresh", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://example.com/");
  fake.files.set(`/cfg/boosts/${boost.id}/styles.css`, "h1 { color: teal !important; }");
  const list = await engine.refresh();
  const reloaded = list.find((entry) => entry.id === boost.id);
  assert.match(reloaded?.css ?? "", /color: teal/);
  const style = [...fake.styles.values()][0];
  assert.match(style.css, /color: teal/);
});

test("zaps and rules persist to boost.json and regenerate CSS", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://example.com/");
  await engine.addZap(boost.id, {
    selector: ".promo",
    relatedSelector: ".promo",
    useRelated: false,
    relatedCount: 3,
    label: "div.promo",
  });
  const ruled = await engine.addRule(boost.id, {
    selector: "article",
    candidates: ["article"],
    declarations: ["max-width: 720px !important;"],
    label: "article",
  });
  assert.equal(ruled.index, 0);
  const saved = JSON.parse(fake.files.get(`/cfg/boosts/${boost.id}/boost.json`) ?? "{}") as {
    zaps: unknown[];
    rules: unknown[];
  };
  assert.equal(saved.zaps.length, 1);
  assert.equal(saved.rules.length, 1);
  const style = [...fake.styles.values()][0];
  assert.match(style.css, /\.promo \{\n  display: none !important;/);
  assert.match(style.css, /max-width: 720px/);
});

test("startPick uses the resident picker and reloads the active tab when none answers", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  const started = await engine.startPick(boost.id, "zap");
  assert.deepEqual(started, { tabId: "tab-1", host: "www.wikipedia.org", reloaded: true });
  assert.deepEqual(fake.scripts.get(resident)?.matches, boost.matches);
  assert.equal(fake.scripts.has("boosts-picker"), false);
  assert.deepEqual(fake.reloads, ["tab-1"]);
  engine.pickerReady();
  assert.ok(fake.broadcasts.some((entry) => entry.topic === "boosts:pick-start"));
  engine.stopPick();
  assert.equal(fake.broadcasts.at(-1)!.topic, "boosts:pick-stop");
  assert.ok(fake.scripts.has(resident));
});

test("kill switch unregisters everything until turned back off", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://example.com/");
  await engine.upsert({ ...boost, tint: "#e6eefc" });
  assert.equal(fake.styles.size, 1);
  await engine.setAllOff(true);
  assert.equal(fake.styles.size, 0);
  await engine.setAllOff(false);
  assert.equal(fake.styles.size, 1);
});

test("panel stays closed on init and toggles open and closed on demand", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelOpen(), false);
  assert.equal(fake.slots.size, 0);

  assert.equal(await engine.togglePanel(), true);
  assert.equal(engine.panelOpen(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(fake.splits.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "page.root");
  assert.equal([...fake.slots.values()][0].mode, "replace");
  assert.equal(([...fake.slots.values()][0].props as { mode?: string }).mode, "split");

  assert.equal(await engine.togglePanel(), false);
  assert.equal(engine.panelOpen(), false);
  assert.equal(fake.slots.size, 0);
  assert.equal(fake.splits.size, 0);

  assert.equal(await engine.togglePanel(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(fake.splits.size, 1);

  assert.equal(await engine.closePanel(), true);
  assert.equal(await engine.closePanel(), true);
  assert.equal(await engine.openPanel(), true);
  assert.equal(await engine.openPanel(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(fake.splits.size, 1);
});

test("reloadBoost re-reads files from disk and refreshes matching tabs", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.upsert({ ...boost, tint: "#e6eefc" });
  assert.match(fake.styles.get(`boost-${boost.id}-style`)?.css ?? "", /#e6eefc/);

  // Simulate an external edit: change styles.css and boost.json on "disk".
  fake.files.set(`/cfg/boosts/${boost.id}/styles.css`, "h1 { color: crimson; }");
  const onDisk = JSON.parse(fake.files.get(`/cfg/boosts/${boost.id}/boost.json`) ?? "{}");
  onDisk.tint = "#f7f1e3";
  fake.files.set(`/cfg/boosts/${boost.id}/boost.json`, JSON.stringify(onDisk));

  const { boost: reloaded, tabs } = await engine.reloadBoost(boost.id);
  assert.equal(reloaded.tint, "#f7f1e3");
  assert.match(fake.styles.get(`boost-${boost.id}-style`)?.css ?? "", /crimson/);
  assert.equal(tabs, 1);
  assert.deepEqual(fake.reloads, ["tab-1"]);

  await assert.rejects(() => engine.reloadBoost("no-such-boost"), /no longer exists/);
});

test("startPick arms the pending pick for both entry paths", async () => {
  const fake = fakeHost();
  noResident(fake);
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  assert.equal(engine.pendingPick(), null);

  await engine.startPick(boost.id, "style");
  assert.equal(engine.pendingPick()?.boostId, boost.id);
  assert.equal(engine.pendingPick()?.mode, "style");
  assert.ok(fake.scripts.has("boosts-picker"));
  assert.deepEqual(fake.reloads, ["tab-1"]);

  engine.stopPick();
  assert.equal(engine.pendingPick(), null);
  assert.equal(fake.scripts.has("boosts-picker"), false);
});

test("panel docks as a split pane, switches sides, pops out to its own window, and docks back", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(fake.slots.size, 0);
  assert.equal(fake.splits.size, 0);
  assert.equal(engine.isPopped(), false);

  // Open panel creates a per-window page.root split pane on the right side.
  assert.equal(await engine.openPanel(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(fake.splits.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "page.root");
  const initialSplit = [...fake.splits.values()][0];
  assert.equal(initialSplit.tabs[0], "tab-1");
  assert.deepEqual(initialSplit.sizes, [72, 28]);

  // Switching sidebar side flips the split order cleanly without opening a second tab.
  const tabCountBeforeFlip = fake.tabs.length;
  await engine.setSidebarSide("left");
  assert.equal(fake.tabs.length, tabCountBeforeFlip);
  assert.equal(fake.splits.size, 1);
  const flippedSplit = [...fake.splits.values()][0];
  assert.equal(flippedSplit.tabs[1], "tab-1");
  assert.deepEqual(flippedSplit.sizes, [28, 72]);

  // Pop out closes the split pane and opens a standalone Boosts window.
  assert.equal(await engine.popOut(), true);
  assert.equal(fake.splits.size, 0);
  assert.equal(fake.slots.size, 1);
  assert.equal(engine.isPopped(), true);
  assert.equal(fake.openedWindows.length, 1);
  assert.match(fake.openedWindows[0], /^ardia:\/\/plugin\/boosts\/popout-/);

  // Even while the popped-out Boosts window is focused, resolveTargetTab still targets the website!
  assert.match(fake.host.activeTab()?.url ?? "", /^ardia:\/\/plugin\/boosts\/popout-/);
  assert.equal(engine.resolveTargetTab("win-1")?.url, "https://www.wikipedia.org/wiki/Boost");

  // Toggle while popped docks back to a split pane and closes the popped-out window tab.
  assert.equal(await engine.togglePanel("win-1"), false);
  assert.equal(engine.isPopped("win-1"), false);
  assert.equal(fake.splits.size, 1);

  // Pop out again, calling popOut twice focuses the existing window instead of opening a second.
  assert.equal(await engine.popOut("win-1"), true);
  assert.equal(await engine.popOut("win-1"), true);
  assert.equal(fake.openedWindows.length, 2);
  assert.equal(fake.focusedTabs.length, 1);

  // Explicit dockBack restores split pane and closes the popout tab.
  assert.equal(await engine.dockBack("win-1"), true);
  assert.equal(engine.isPopped("win-1"), false);
  assert.equal(fake.splits.size, 1);

  // Pop out and close explicitly: leaves zero slots and zero splits.
  assert.equal(await engine.popOut("win-1"), true);
  assert.equal(await engine.closePanel("win-1"), true);
  assert.equal(fake.slots.size, 0);
  assert.equal(fake.splits.size, 0);
  assert.equal(engine.panelOpen(), false);
  assert.equal(engine.isPopped(), false);
});

test("concurrent popOut and closePanel never leak an orphaned mount", async () => {
  const fake = fakeHost();
  const baseRegisterSlot = fake.host.registerSlot;
  fake.host.registerSlot = async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return baseRegisterSlot(options);
  };
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");

  const p1 = engine.popOut("win-1");
  const p2 = engine.syncWindowPanels();
  const p3 = engine.closePanel("win-1");
  await Promise.all([p1, p2, p3]);

  assert.equal(fake.slots.size, 0);
  assert.equal(fake.splits.size, 0);
  assert.equal(engine.panelOpen("win-1"), false);
  assert.equal(engine.isPopped("win-1"), false);
});

test("split panels are strictly per-window, allow simultaneous windows, and move on toggle", async () => {
  const fake = fakeHost();
  fake.tabs.push({
    id: "tab-w2",
    windowId: "win-2",
    url: "https://github.com/",
    title: "GitHub",
    favicon: null,
    active: true,
  });
  const engine = createEngine(fake.host);
  await engine.init();

  // Never auto-opens on init.
  assert.deepEqual(engine.openWindowIds(), []);
  assert.equal(fake.slots.size, 0);

  // Open Boosts in win-1 only — win-2 stays completely untouched.
  assert.equal(await engine.togglePanel(), true);
  assert.deepEqual(engine.openWindowIds(), ["win-1"]);
  assert.equal(engine.panelOpen("win-1"), true);
  assert.equal(engine.panelOpen("win-2"), false);
  assert.equal(fake.splits.size, 1);
  assert.equal([...fake.splits.values()][0].windowId, "win-1");

  // Focus win-2 and open Boosts there too: both windows now have independent splits!
  fake.setActiveTabIndex(2);
  assert.equal(await engine.togglePanel(), true);
  assert.deepEqual(engine.openWindowIds().sort(), ["win-1", "win-2"]);
  assert.equal(fake.splits.size, 2);
  assert.equal(fake.slots.size, 2);

  // Switch to tab-2 in win-1 and press togglePanel: moves win-1's Boosts split to tab-2!
  fake.tabs[0].active = false;
  fake.tabs[1].active = true;
  fake.setActiveTabIndex(1);
  assert.equal(await engine.togglePanel("win-1"), true);
  const win1Split = [...fake.splits.values()].find((s) => s.windowId === "win-1");
  assert.ok(win1Split?.tabs.includes("tab-2"));

  // Closing win-1 leaves win-2's Boosts split untouched.
  assert.equal(await engine.closePanel("win-1"), true);
  assert.deepEqual(engine.openWindowIds(), ["win-2"]);
  assert.equal(fake.splits.size, 1);
  assert.equal([...fake.splits.values()][0].windowId, "win-2");

  // Manually closing win-2's panel tab cleans up the slot on syncWindowPanels({ checkClosed: true }).
  const win2BoostTab = fake.tabs.find((t) => t.windowId === "win-2" && t.url.startsWith("ardia://plugin/boosts/"));
  assert.ok(win2BoostTab);
  await fake.host.closeTab!(win2BoostTab.id);
  await engine.syncWindowPanels({ checkClosed: true });
  assert.deepEqual(engine.openWindowIds(), []);
  assert.equal(fake.slots.size, 0);
});

test("opening Boosts on a tab in an existing 2-pane split adds a 3rd pane; 3-pane split falls back to pop-out window", async () => {
  const fake = fakeHost();
  await fake.host.createSplit!(["tab-1", "tab-2"], "horizontal");
  const engine = createEngine(fake.host);
  await engine.init();

  // Existing 2-pane split -> separates and creates a 3-pane split with Boosts on the right.
  assert.equal(await engine.openPanel("win-1"), true);
  assert.equal(fake.splits.size, 1);
  const split = [...fake.splits.values()][0];
  assert.equal(split.tabs.length, 3);
  assert.equal(split.tabs[0], "tab-1");
  assert.equal(split.tabs[1], "tab-2");
  assert.deepEqual(split.sizes, [37, 37, 26]);

  // Closing Boosts leaves the original 2-pane split intact!
  await engine.closePanel("win-1");
  assert.equal(fake.splits.size, 1);
  assert.deepEqual([...fake.splits.values()][0].tabs, ["tab-1", "tab-2"]);

  // Existing 3-pane split -> falls back gracefully to standalone pop-out window.
  fake.tabs.push({ id: "tab-3", windowId: "win-1", url: "https://news.ycombinator.com/", title: "HN", favicon: null, active: false });
  await fake.host.separateSplit!([...fake.splits.keys()][0]);
  await fake.host.createSplit!(["tab-1", "tab-2", "tab-3"], "horizontal");
  assert.equal(await engine.openPanel("win-1"), true);
  assert.equal(engine.isPopped("win-1"), true);
  assert.equal(fake.openedWindows.length, 1);
});

test("remove deletes files and registrations", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://example.com/");
  await engine.upsert({ ...boost, tint: "#e6eefc", js: "console.log(1);" });
  assert.equal(fake.styles.size, 1);
  await engine.remove(boost.id);
  assert.equal(fake.styles.size, 0);
  assert.equal(fake.scripts.size, 0);
  assert.equal(fake.files.has(`/cfg/boosts/${boost.id}/boost.json`), false);
  assert.equal(engine.get(boost.id), null);
});

test("syncBoost pushes styles.css live via updateStyle without reloading tabs", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.upsert({ ...boost, css: "h1 { color: navy !important; }" });
  assert.equal(fake.styleUpdates.length, 0);
  assert.equal(fake.reloads.length, 0);

  // Edit styles.css directly on disk.
  fake.files.set(`/cfg/boosts/${boost.id}/styles.css`, "h1 { color: crimson !important; }");
  const first = await engine.syncBoost(boost.id);
  assert.equal(first.changed, true);
  assert.equal(first.cssChanged, true);
  assert.equal(first.jsChanged, false);
  assert.equal(fake.reloads.length, 0);
  assert.equal(fake.styleUpdates.length, 1);
  assert.match(fake.styles.get(`boost-${boost.id}-style`)?.css ?? "", /crimson/);
  assert.equal(engine.lastLiveUpdate()?.boostId, boost.id);
  assert.equal(engine.lastLiveUpdate()?.kind, "css");
  assert.deepEqual(engine.lastLiveUpdate()?.files, ["styles.css"]);

  // Edit boost.json directly on disk (e.g. change tint): also updates live without reload.
  const meta = JSON.parse(fake.files.get(`/cfg/boosts/${boost.id}/boost.json`) ?? "{}");
  meta.tint = "#f7f1e3";
  fake.files.set(`/cfg/boosts/${boost.id}/boost.json`, JSON.stringify(meta));
  const jsonSync = await engine.syncBoost(boost.id);
  assert.equal(jsonSync.changed, true);
  assert.equal(jsonSync.cssChanged, true);
  assert.equal(jsonSync.jsChanged, false);
  assert.equal(fake.reloads.length, 0);
  engine.flushStyles();
  assert.match(fake.styles.get(`boost-${boost.id}-style`)?.css ?? "", /#f7f1e3/);
  assert.deepEqual(engine.lastLiveUpdate()?.files, ["boost.json"]);

  // Calling syncBoost again with no further disk edits is a no-op.
  const second = await engine.syncBoost(boost.id);
  assert.equal(second.changed, false);
  assert.equal(fake.styleUpdates.length, 2);
  assert.equal(fake.reloads.length, 0);
});

test("watch mode is off by default, filters irrelevant files, and toggles cleanly", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const paths = () => [...fake.watched.values()].map((entry) => entry.path);
  assert.equal(engine.watchMode(), false);
  assert.equal(fake.watched.size, 0);

  // Turning watch mode on registers root and subfolder watches.
  await engine.setWatchMode(true);
  assert.equal(engine.watchMode(), true);
  assert.ok(paths().includes("/cfg/boosts"));
  assert.ok(paths().includes("/cfg/boosts/example-wikipedia-reading"));

  const boost = await engine.newBoostForUrl("https://example.com/");
  engine.setWatchedBoost(boost.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(paths().includes(`/cfg/boosts/${boost.id}`));

  // Irrelevant paths (.DS_Store, .git) should not trigger sync/reload.
  let readsAfter = 0;
  const origReadText = fake.host.readText;
  fake.host.readText = async (p) => {
    readsAfter += 1;
    return origReadText(p);
  };
  for (const entry of fake.watched.values()) {
    entry.onChange("/cfg/boosts/.DS_Store");
    entry.onChange("/cfg/boosts/.git/index");
    entry.onChange(`/cfg/boosts/${boost.id}/.styles.css.swp`);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(readsAfter, 0);

  // Pausing watch mode drops all watches; resuming brings them back.
  await engine.setWatchMode(false);
  assert.equal(engine.watchMode(), false);
  assert.equal(fake.watched.size, 0);

  await engine.setWatchMode(true);
  assert.equal(engine.watchMode(), true);
  assert.ok(paths().includes("/cfg/boosts"));
  assert.ok(paths().includes(`/cfg/boosts/${boost.id}`));
});

test("sidebar side persists across restarts", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.sidebarSide(), "right");
  assert.equal(await engine.setSidebarSide("left"), true);
  const restarted = createEngine(fake.host);
  await restarted.init();
  assert.equal(restarted.sidebarSide(), "left");
});

test("isMountLive tracks live per-window panel mounts accurately", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.isMountLive(999), false);

  await engine.openPanel("win-1");
  const mountId = ([...fake.slots.values()][0].props as { mountId: number }).mountId;
  assert.equal(engine.isMountLive(mountId), true);

  await engine.closePanel("win-1");
  assert.equal(engine.isMountLive(mountId), false);
});

test("ensureBoostFile creates missing file, preserves existing, and wraps exists errors", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();

  const cssPath = await engine.ensureBoostFile("my-boost", "styles.css");
  assert.equal(cssPath, "/cfg/boosts/my-boost/styles.css");
  assert.equal(fake.files.get(cssPath), "");

  fake.files.set(cssPath, "h1 { color: red; }");
  await engine.ensureBoostFile("my-boost", "styles.css");
  assert.equal(fake.files.get(cssPath), "h1 { color: red; }");

  fake.host.exists = async () => {
    throw new Error("permission denied");
  };
  await assert.rejects(() => engine.ensureBoostFile("my-boost", "script.js"), /Could not check script\.js: permission denied/);
});

test("startPick registers all boost match patterns and cleans up on reload failure", async () => {
  const fake = fakeHost();
  noResident(fake);
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.upsert({
    ...boost,
    matches: ["*://*.wikipedia.org/*", "*://*.wikimedia.org/*"],
  });

  await engine.startPick(boost.id, "style");
  assert.deepEqual(fake.scripts.get("boosts-picker")?.matches, ["*://*.wikipedia.org/*", "*://*.wikimedia.org/*"]);

  engine.stopPick();
  fake.host.reloadTab = async () => {
    throw new Error("tab closed");
  };
  await assert.rejects(() => engine.startPick(boost.id, "zap"), /tab closed/);
  assert.equal(engine.pendingPick(), null);
  assert.equal(fake.scripts.has("boosts-picker"), false);
});

test("seeded flag prevents re-seeding examples after deleting all boosts", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  const first = await engine.init();
  assert.equal(first.boosts.length, 2);

  for (const b of first.boosts) {
    await engine.remove(b.id);
  }
  assert.equal(engine.list().length, 0);

  const engine2 = createEngine(fake.host);
  const second = await engine2.init();
  assert.equal(second.boosts.length, 0);
});

test("disabling or removing one boost re-applies chrome tint from another active boost", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const b1 = await engine.newBoostForUrl("https://example.com/");
  const b2 = await engine.newBoostForUrl("https://example.com/");
  await engine.upsert({ ...b1, tint: "#e6eefc", tintChrome: true });
  await engine.upsert({ ...b2, tint: "#f7f1e3", tintChrome: true });
  assert.equal((fake.siteThemes.get("*.example.com") as { tokens?: { accent?: string } })?.tokens?.accent, "#f7f1e3");

  await engine.upsert({ ...b2, enabled: false });
  assert.equal((fake.siteThemes.get("*.example.com") as { tokens?: { accent?: string } })?.tokens?.accent, "#e6eefc");

  await engine.remove(b2.id);
  assert.equal((fake.siteThemes.get("*.example.com") as { tokens?: { accent?: string } })?.tokens?.accent, "#e6eefc");

  await engine.remove(b1.id);
  assert.equal(fake.siteThemes.has("*.example.com"), false);
});

test("onPickApplied notifies listeners and supports unsubscribe", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const seen: { mode: string; boostId: string }[] = [];
  const off = engine.onPickApplied((event) => seen.push(event));
  engine.notifyPickApplied({ mode: "style", boostId: "abc" });
  off();
  engine.notifyPickApplied({ mode: "zap", boostId: "def" });
  assert.deepEqual(seen, [{ mode: "style", boostId: "abc" }]);
});

test("setDir keeps previous dir when readDir fails", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const initialDir = engine.dir();

  const origReadDir = fake.host.readDir;
  fake.host.readDir = async (path) => {
    if (path === "/bad/dir") throw new Error("not readable");
    return origReadDir(path);
  };
  await assert.rejects(() => engine.setDir("/bad/dir"), /not readable/);
  assert.equal(engine.dir(), initialDir);
  assert.equal(engine.settings().dir, undefined);
});

test("startWatching tolerates unwatch throwing", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.setWatchMode(true);

  fake.host.unwatch = () => {
    throw new Error("stale watch id");
  };
  await assert.doesNotReject(() => engine.setDir("/cfg/boosts"));
});

test("stopPick does not call unregisterScript when no picker is active", async () => {
  const fake = fakeHost();
  let pickerUnregisterCalls = 0;
  const origUnregister = fake.host.unregisterScript;
  fake.host.unregisterScript = (id) => {
    if (id === "boosts-picker") pickerUnregisterCalls += 1;
    return origUnregister(id);
  };
  noResident(fake);
  const engine = createEngine(fake.host);
  await engine.init();

  engine.stopPick();
  engine.stopPick();
  assert.equal(pickerUnregisterCalls, 0);

  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.startPick(boost.id, "zap");
  engine.stopPick();
  assert.equal(pickerUnregisterCalls, 1);
  engine.stopPick();
  assert.equal(pickerUnregisterCalls, 1);
});

test("applyForSite errors do not cause repeated style re-registration on refresh, and untinted boosts skip applyForSite", async () => {
  const fake = fakeHost();
  let applySiteCalls = 0;
  let registerStyleCalls = 0;
  const origRegister = fake.host.registerStyle;
  fake.host.registerStyle = (style) => {
    registerStyleCalls += 1;
    return origRegister(style);
  };
  fake.host.applyForSite = () => {
    applySiteCalls += 1;
    throw new Error("theme capability unavailable");
  };

  const engine = createEngine(fake.host);
  await engine.init();

  // Untinted boost should not call applyForSite at all.
  const b1 = await engine.newBoostForUrl("https://example.com/");
  await engine.upsert({ ...b1, css: "h1 { color: red; }", tintChrome: false });
  assert.equal(applySiteCalls, 0);
  const callsAfterCreate = registerStyleCalls;

  // Tinted boost whose applyForSite throws should still record its signature
  // so subsequent refresh() polls do not re-register styles endlessly.
  await engine.upsert({ ...b1, css: "h1 { color: blue; }", tint: "#e6eefc", tintChrome: true });
  const callsAfterTint = registerStyleCalls;
  assert.equal(applySiteCalls, 1);
  assert.ok(callsAfterTint >= callsAfterCreate);

  await engine.refresh();
  await engine.refresh();
  assert.equal(registerStyleCalls, callsAfterTint);
  assert.equal(applySiteCalls, 1);
});

test("multi-space windows prefer host.activeTab() over another space's active tab", async () => {
  const fake = fakeHost();
  // Simulate a second Space in the same window that also has active: true.
  fake.tabs.unshift({
    id: "tab-space-a",
    windowId: "win-1",
    url: "https://space-a.example/",
    title: "Space A",
    favicon: null,
    active: true,
  });
  // host.activeTab() points to tab-1 (index 1 after unshift).
  fake.setActiveTabIndex(1);

  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.resolveTargetTab("win-1")?.id, "tab-1");
  assert.equal(await engine.openPanel(), true);
  assert.equal(fake.splits.size, 1);
  assert.ok([...fake.splits.values()][0].tabs.includes("tab-1"));

  // syncWindowPanels keeps the split paired with tab-1, NOT bouncing to tab-space-a.
  await engine.syncWindowPanels();
  assert.equal(engine.resolveTargetTab("win-1")?.id, "tab-1");
  assert.equal(fake.splits.size, 1);
  assert.ok([...fake.splits.values()][0].tabs.includes("tab-1"));
});

test("onBoostsChanged fires only on real changes and syncWindowPanels uses O(1) fast path", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();

  let notifications = 0;
  const off = engine.onBoostsChanged(() => {
    notifications += 1;
  });

  // Unchanged refresh should not notify.
  await engine.refresh();
  assert.equal(notifications, 0);

  // Upsert notifies.
  const b = await engine.newBoostForUrl("https://example.com/");
  assert.equal(notifications, 1);

  // External file edit synced via syncBoost notifies once; no-op syncBoost does not.
  fake.files.set(`/cfg/boosts/${b.id}/styles.css`, "h1 { color: teal; }");
  await engine.syncBoost(b.id);
  assert.equal(notifications, 2);
  await engine.syncBoost(b.id);
  assert.equal(notifications, 2);

  off();

  // Single open panel whose active tab didn't change skips listTabs() scan.
  await engine.openPanel();
  let listTabsCalls = 0;
  const origListTabs = fake.host.listTabs;
  fake.host.listTabs = () => {
    listTabsCalls += 1;
    return origListTabs();
  };
  await engine.syncWindowPanels();
  assert.equal(listTabsCalls, 0);
});

const boostsTabs = (fake: ReturnType<typeof fakeHost>) => fake.tabs.filter((tab) => tab.url.startsWith("ardia://plugin/"));
const zapFor = (selector: string) => ({ selector, relatedSelector: null, useRelated: false, relatedCount: 0, label: selector });

test("a panel's mount is live before its tab or window can render", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const liveAtOpen: boolean[] = [];
  const lastMount = () => ([...fake.slots.values()].at(-1)?.props as { mountId: number }).mountId;
  const { newTab, openWindow } = fake.host;
  fake.host.newTab = async (options) => {
    liveAtOpen.push(engine.isMountLive(lastMount()));
    return newTab!(options);
  };
  fake.host.openWindow = async (url) => {
    liveAtOpen.push(engine.isMountLive(lastMount()));
    return openWindow!(url);
  };
  await engine.openPanel("win-1");
  await engine.popOut("win-1");
  assert.deepEqual(liveAtOpen, [true, true]);
});

test("a panel that fails to open leaves no mount, tab, or slot and reports why", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  fake.host.createSplit = async () => {
    throw new Error("split refused");
  };
  assert.equal(await engine.openPanel("win-1"), false);
  assert.match(engine.lastPanelError(), /split refused/);
  assert.equal(engine.isMountLive(1), false);
  assert.equal(fake.slots.size, 0);
  assert.equal(boostsTabs(fake).length, 0);
});

test("openPanel leaves a pop-out alone; dockBack docks it", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.popOut("win-1");
  fake.setActiveTabIndex(0);
  assert.equal(await engine.openPanel("win-1"), true);
  assert.equal(engine.isPopped("win-1"), true);
  assert.equal(fake.splits.size, 0);
  assert.equal(await engine.dockBack("win-1"), true);
  assert.equal(engine.isPopped("win-1"), false);
});

test("a failed pop out keeps the docked panel, and a failed dock keeps the pop-out", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  const { openWindow, createSplit } = fake.host;
  fake.host.openWindow = async () => {
    throw new Error("no window");
  };
  assert.equal(await engine.popOut("win-1"), false);
  assert.equal(engine.panelOpen("win-1"), true);
  assert.equal(engine.isPopped("win-1"), false);
  assert.equal(fake.slots.size, 1);

  fake.host.openWindow = openWindow;
  await engine.popOut("win-1");
  fake.host.createSplit = async () => {
    throw new Error("no split");
  };
  assert.equal(await engine.dockBack("win-1"), false);
  assert.equal(engine.isPopped("win-1"), true);
  assert.equal(fake.slots.size, 1);
  fake.host.createSplit = createSplit;
});

test("a pop-out missing from the tab list survives other tabs closing, until its window goes", async () => {
  const fake = fakeHost();
  const windows = new Set<string>();
  fake.host.openWindow = async () => {
    windows.add("little-1");
    return { windowId: "little-1", tabId: "little-tab", little: true };
  };
  fake.host.closeWindow = async (id) => {
    windows.delete(id);
  };
  fake.host.windowExists = async (id) => windows.has(id);
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.popOut("win-1");
  await engine.syncWindowPanels({ checkClosed: true });
  assert.equal(engine.isPopped("win-1"), true);

  windows.clear();
  await engine.syncWindowPanels({ checkClosed: true });
  assert.equal(engine.panelOpen("win-1"), false);
  assert.equal(fake.slots.size, 0);
});

test("panel tabs restored from an earlier run are closed, and new ones never collide with them", async () => {
  const fake = fakeHost();
  const before = createEngine(fake.host);
  await before.init();
  await before.openPanel("win-1");
  const oldUrl = boostsTabs(fake)[0].url;

  fake.slots.clear();
  const after = createEngine(fake.host);
  await after.init();
  assert.equal(boostsTabs(fake).length, 0);
  await after.openPanel("win-1");
  assert.equal(boostsTabs(fake).length, 1);
  assert.notEqual(boostsTabs(fake)[0].url, oldUrl);

  // A tab restored late is swept too, without touching the live panel.
  fake.tabs.push({ id: "late", windowId: "win-1", url: oldUrl, title: "Boosts", active: false });
  await after.closeStaleTabs();
  assert.equal(boostsTabs(fake).length, 1);
  assert.equal(after.panelOpen("win-1"), true);
});

test("a window without a website never borrows another window's tab", async () => {
  const fake = fakeHost();
  fake.tabs.push({ id: "blank", windowId: "win-2", url: "ardia://newtab", title: "New Tab", active: true });
  fake.setActiveTabIndex(2);
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/");
  assert.equal(engine.resolveTargetTab("win-2")?.id, "blank");
  await assert.rejects(() => engine.startPick(boost.id, "zap", "win-2"), /Open the website/);
  assert.deepEqual(fake.reloads, []);
});

test("startPick refuses a boost that does not run on the current site", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://github.com/");
  await assert.rejects(() => engine.startPick(boost.id, "zap", "win-1"), /does not run on www\.wikipedia\.org/);
  assert.equal(engine.pendingPick(), null);
  assert.deepEqual(fake.reloads, []);
});

test("edit keeps changes made to the files outside the panel", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { id } = await engine.newBoostForUrl("https://example.com/");
  const json = `/cfg/boosts/${id}/boost.json`;
  const css = `/cfg/boosts/${id}/styles.css`;
  fake.files.set(css, "h1 { color: red; }");
  fake.files.set(json, JSON.stringify({ ...JSON.parse(fake.files.get(json)!), hue: 90 }));

  await engine.edit(id, { tint: "#f7f1e3" });
  await engine.edit(id, (current) => ({ css: `${current.css}\np { color: blue; }` }));
  const saved = JSON.parse(fake.files.get(json)!);
  assert.equal(saved.hue, 90);
  assert.equal(saved.tint, "#f7f1e3");
  assert.match(fake.files.get(css)!, /color: red[^]*color: blue/);
});

test("edit refuses to overwrite a boost.json it cannot read", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { id } = await engine.newBoostForUrl("https://example.com/");
  fake.files.set(`/cfg/boosts/${id}/boost.json`, "{ half-finished");
  await assert.rejects(() => engine.edit(id, { hue: 15 }), /not valid JSON/);
  await assert.rejects(() => engine.syncBoost(id), /not valid JSON/);
  assert.equal(fake.files.get(`/cfg/boosts/${id}/boost.json`), "{ half-finished");
});

test("overlapping zaps and edits are all kept", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { id } = await engine.newBoostForUrl("https://example.com/");
  await Promise.all([
    engine.addZap(id, zapFor(".a")),
    engine.addZap(id, zapFor(".b")),
    engine.edit(id, (current) => ({ hue: current.hue + 15 })),
    engine.edit(id, (current) => ({ hue: current.hue + 15 })),
  ]);
  assert.deepEqual(engine.get(id)?.zaps.map((zap) => zap.selector), [".a", ".b"]);
  assert.equal(engine.get(id)?.hue, 30);
});

test("joining an existing split keeps its proportions and restores it on failure", async () => {
  const fake = fakeHost();
  const { createSplit, listSplits } = fake.host;
  fake.host.listSplits = async (windowId) =>
    (await listSplits!(windowId)).map((split) => ({ ...split, orientation: "horizontal", sizes: split.tabs.length === 2 ? [0.75, 0.25] : [] }));
  await createSplit!(["tab-1", "tab-2"]);
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  assert.deepEqual([...fake.splits.values()][0].sizes, [55.5, 18.5, 26]);
  await engine.closePanel("win-1");

  fake.host.createSplit = async (tabs, orientation) => {
    if (tabs.length === 3) throw new Error("split refused");
    return createSplit!(tabs, orientation);
  };
  assert.equal(await engine.openPanel("win-1"), false);
  assert.equal(fake.splits.size, 1);
  assert.deepEqual([...fake.splits.values()][0].tabs, ["tab-1", "tab-2"]);
  assert.deepEqual([...fake.splits.values()][0].sizes, [0.75, 0.25]);
});

test("a stacked split is left as it is and Boosts pops out", async () => {
  const fake = fakeHost();
  const { listSplits } = fake.host;
  await fake.host.createSplit!(["tab-1", "tab-2"], "vertical");
  fake.host.listSplits = async (windowId) => (await listSplits!(windowId)).map((split) => ({ ...split, orientation: "vertical" }));
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(await engine.openPanel("win-1"), true);
  assert.equal(engine.isPopped("win-1"), true);
  assert.deepEqual([...fake.splits.values()][0].tabs, ["tab-1", "tab-2"]);
});

test("a panel Ardia refuses to close stays tracked and can be closed later", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  const { closeTab } = fake.host;
  fake.host.closeTab = async () => {
    throw new Error("busy");
  };
  assert.equal(await engine.closePanel("win-1"), false);
  assert.match(engine.lastPanelError(), /busy/);
  assert.equal(engine.panelOpen("win-1"), true);
  fake.host.closeTab = closeTab;
  assert.equal(await engine.closePanel("win-1"), true);
  assert.equal(fake.slots.size, 0);
});

test("when the old panel will not close, the replacement is undone and the error is reported", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.popOut("win-1");
  const popoutMount = ([...fake.slots.values()][0].props as { mountId: number }).mountId;
  fake.host.windowExists = async () => true;
  const { closeWindow } = fake.host;
  fake.host.closeWindow = async () => {
    throw new Error("busy");
  };
  assert.equal(await engine.dockBack("win-1"), false);
  assert.match(engine.lastPanelError(), /busy/);
  assert.equal(engine.isPopped("win-1"), true);
  assert.equal(engine.isMountLive(popoutMount), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(fake.splits.size, 0);
  fake.host.closeWindow = closeWindow;
  assert.equal(await engine.closePanel("win-1"), true);
  assert.equal(fake.slots.size, 0);
});

test("with several active tabs in a window, the most recent one wins", async () => {
  const fake = fakeHost();
  fake.tabs[0].lastActiveAt = 100;
  Object.assign(fake.tabs[1], { active: true, lastActiveAt: 900 });
  fake.tabs.push({ id: "other", windowId: "win-2", url: "https://github.com/", title: "", active: true });
  fake.setActiveTabIndex(2);
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.resolveTargetTab("win-1")?.id, "tab-2");
});

test("copying styles onto an existing rule adds what is missing and keeps the user's values", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { id } = await engine.newBoostForUrl("https://example.com/");
  const rule = { selector: ".x", candidates: [".x"], label: ".x", declarations: ["color: red !important;"] };
  await engine.addRule(id, rule);
  const { boost, index } = await engine.addRule(id, { ...rule, declarations: ["color: blue;", "margin-top: 4px;"] });
  assert.equal(index, 0);
  assert.equal(boost.rules.length, 1);
  assert.deepEqual(boost.rules[0].declarations, ["margin-top: 4px;", "color: red !important;"]);
});

test("the boost limit warning appears only when a folder was really skipped", async () => {
  const fake = fakeHost();
  const add = (n: number) =>
    fake.files.set(`/cfg/boosts/b${String(n).padStart(2, "0")}/boost.json`, JSON.stringify({ name: `B${n}`, matches: ["*://a.com/*"] }));
  for (let n = 0; n < 24; n += 1) add(n);
  const engine = createEngine(fake.host);
  assert.deepEqual((await engine.init()).problems, []);
  add(24);
  assert.equal((await engine.refresh()).length, 24);
  assert.match(engine.problems()[0], /limit reached/);
});

test("settings from older versions lose their unused panel sizes", async () => {
  const fake = fakeHost();
  fake.storage.set("boosts.settings.v1", { sidebarWidth: 400, popGeom: { x: 1 }, sidebarSide: "left", seeded: true });
  const engine = createEngine(fake.host);
  await engine.init();
  assert.deepEqual(engine.settings(), { sidebarSide: "left", seeded: true });
});

test("a boost folder that disappears is fully removed, and applies again when restored", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { id } = await engine.newBoostForUrl("https://example.com/");
  await engine.edit(id, { tint: "#f7f1e3", tintChrome: true });
  const saved = [...fake.files].filter(([path]) => path.startsWith(`/cfg/boosts/${id}/`));
  await fake.host.remove(`/cfg/boosts/${id}`);
  await engine.refresh();
  assert.equal(engine.get(id), null);
  assert.equal(fake.styles.size, 0);
  assert.equal(fake.siteThemes.size, 0);
  for (const [path, text] of saved) fake.files.set(path, text);
  await engine.refresh();
  assert.equal(fake.styles.size, 1);
  assert.equal(fake.siteThemes.size, 1);
});

test("chrome tints follow the boosts that remain after a folder is removed or switched", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const accent = () => (fake.siteThemes.get("*.example.com") as { tokens: { accent: string } } | undefined)?.tokens.accent;
  const a = await engine.newBoostForUrl("https://example.com/");
  const b = await engine.newBoostForUrl("https://example.com/");
  await engine.edit(a.id, { tint: "#f7f1e3", tintChrome: true });
  await engine.edit(b.id, { tint: "#14181d", tintChrome: true });
  assert.equal(accent(), "#14181d");
  await fake.host.remove(`/cfg/boosts/${b.id}`);
  await engine.refresh();
  assert.equal(accent(), "#f7f1e3");

  await engine.setDir("/other");
  assert.equal(accent(), undefined);
  assert.equal(fake.styles.size, 0);
  await engine.resetDir();
  assert.equal(accent(), "#f7f1e3");
  assert.equal(fake.styles.size, 1);
});

test("the panel opens in the dock by default, and a pop-out returns there", async () => {
  const fake = fakeHost();
  // Settings saved by 0.1.25 are dropped, so the default applies.
  fake.storage.set("boosts.settings.v1", { panelStyle: "split", lastPlace: "window", seeded: true });
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelStyle(), "dock");
  assert.deepEqual(engine.settings(), { seeded: true });

  assert.equal(await engine.togglePanel("win-1"), true);
  assert.equal(fake.docks.size, 1);
  assert.equal(await engine.openPanel("win-1"), true);
  assert.equal(await engine.togglePanel("win-1"), false);
  assert.equal(engine.panelOpen(), false);

  await engine.openPanel("win-1");
  assert.equal(await engine.popOut(), true);
  assert.equal(fake.docks.size, 0);
  assert.equal(engine.isPopped("win-1"), true);
  assert.equal(await engine.dockBack("win-1"), true);
  assert.equal(fake.slots.size, 0);
  assert.equal(fake.docks.size, 1);

  // Closing a pop-out does not make the next one a pop-out.
  await engine.popOut();
  assert.equal(await engine.togglePanel("win-1"), false);
  assert.equal(await engine.togglePanel("win-1"), true);
  assert.equal(fake.docks.size, 1);
  assert.equal(fake.splits.size, 0);
});

test("a panel already sees the new side and style when it first draws", async () => {
  const fake = fakeHost();
  fake.storage.clear();
  const seen: string[] = [];
  const engine = createEngine(fake.host);
  const { registerDock, registerSlot } = fake.host;
  fake.host.registerDock = async (options) => {
    seen.push(`${options.edge}:${engine.sidebarSide()}:${engine.panelStyle()}`);
    return registerDock!(options);
  };
  fake.host.registerSlot = async (options) => {
    seen.push(engine.panelStyle());
    return registerSlot(options);
  };
  await engine.init();
  await engine.openPanel("win-1");
  await engine.setSidebarSide("left");
  await engine.setSidebarSide("right");
  await engine.setPanelStyle("split", "win-1");
  await engine.setPanelStyle("dock", "win-1");
  assert.deepEqual(seen, ["right:right:dock", "left:left:dock", "right:right:dock", "split", "right:right:dock"]);
  assert.equal(fake.docks.size, 1);

  fake.host.registerDock = async () => {
    throw new Error("no");
  };
  assert.equal(await engine.setSidebarSide("left"), false);
  assert.equal(engine.sidebarSide(), "right");
});

test("changing the panel style moves the open panel and closes the other splits", async () => {
  const fake = fakeHost();
  fake.tabs.push({ id: "tab-3", windowId: "win-2", profile: "default", url: "https://example.org/", title: "Org", favicon: null, active: true });
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  await engine.openPanel("win-2");
  assert.equal(fake.splits.size, 2);
  assert.equal(await engine.setPanelStyle("dock", "win-1"), true);
  assert.equal(fake.splits.size, 0);
  assert.equal(fake.slots.size, 0);
  assert.equal(fake.docks.size, 1);

  assert.equal(await engine.setPanelStyle("split", "win-1"), true);
  assert.equal(fake.docks.size, 0);
  assert.equal(fake.splits.size, 1);
});

test("dock style keeps the old panel and style when a move fails", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { openWindow, registerDock, createSplit, unregisterMount } = fake.host;
  const fail = async () => {
    throw new Error("no");
  };

  await engine.openPanel("win-1");
  fake.host.registerDock = fail;
  assert.equal(await engine.setPanelStyle("dock", "win-1"), false);
  assert.match(engine.lastPanelError(), /dock/i);
  assert.equal(engine.panelStyle(), "split");
  assert.equal(fake.splits.size, 1);

  fake.host.registerDock = registerDock;
  await engine.setPanelStyle("dock", "win-1");
  fake.host.openWindow = fail;
  assert.equal(await engine.popOut("win-1"), false);
  assert.equal(fake.docks.size, 1);
  fake.host.createSplit = fail;
  assert.equal(await engine.setPanelStyle("split", "win-1"), false);
  assert.equal(engine.panelStyle(), "dock");
  assert.equal(fake.docks.size, 1);

  // A dock Ardia will not remove stays tracked, and its replacement goes.
  fake.host.openWindow = openWindow;
  fake.host.createSplit = createSplit;
  const dockHandle = [...fake.docks.keys()][0];
  fake.host.unregisterMount = async (handle) => (handle === dockHandle ? fail() : unregisterMount(handle));
  assert.equal(await engine.popOut("win-1"), false);
  assert.equal(engine.isPopped("win-1"), false);
  assert.equal(engine.panelOpen("win-1"), true);
  assert.equal(fake.slots.size, 0);
  fake.host.unregisterMount = unregisterMount;
  assert.equal(await engine.togglePanel("win-1"), false);
  assert.equal(engine.panelOpen(), false);
});

test("closing the dock from its own button leaves nothing behind", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.setPanelStyle("dock");
  await engine.dockBack();
  const { mountId } = [...fake.docks.values()][0].props as { mountId: number };
  engine.setWatchedBoost("some-boost", "dock");
  assert.equal(await engine.closePanel(undefined, mountId), true);
  assert.equal(fake.docks.size, 0);
  assert.equal(engine.isMountLive(mountId), false);
});

test("undo and redo step through edits, new boosts, and deletes", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.canUndo(), false);
  assert.equal(await engine.undo(), null);

  const boost = await engine.newBoostForUrl("https://news.example.com/");
  const id = boost.id;
  await engine.addZap(id, { selector: ".ad", relatedSelector: null, useRelated: false, relatedCount: 0, label: "ad" });
  await engine.edit(id, { tint: "#f7f1e3" });
  await engine.edit(id, { tint: "#f7f1e3" });

  assert.equal((await engine.undo())?.what, "tint");
  assert.equal(engine.get(id)?.tint, null);
  assert.equal(engine.get(id)?.zaps.length, 1);
  assert.equal((await engine.undo())?.what, "zaps");
  assert.equal(engine.get(id)?.zaps.length, 0);
  assert.doesNotMatch(fake.styles.get(`boost-${id}-style`)?.css ?? "", /\.ad/);
  assert.equal((await engine.redo())?.what, "zaps");
  assert.equal(engine.get(id)?.zaps.length, 1);
  assert.match(fake.styles.get(`boost-${id}-style`)?.css ?? "", /\.ad/);

  // A new change drops the steps that were undone.
  await engine.edit(id, { css: "p { color: red; }" });
  assert.equal(engine.canRedo(), false);

  // Undoing a delete restores edits made outside the panel just before it.
  fake.files.set(`/cfg/boosts/${id}/styles.css`, "p { color: green; }");
  await engine.remove(id);
  assert.equal(engine.get(id), null);
  const restored = await engine.undo();
  assert.equal(restored?.exists, true);
  assert.equal(fake.files.get(`/cfg/boosts/${id}/styles.css`), "p { color: green; }");
  assert.equal(engine.get(id)?.zaps.length, 1);
  await engine.redo();
  assert.equal(engine.get(id), null);
});

test("undoing a new boost removes it, unless its folder has other files", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const first = await engine.newBoostForUrl("https://a.example/");
  assert.equal((await engine.undo())?.exists, false);
  assert.equal(engine.get(first.id), null);
  assert.equal((await engine.redo())?.exists, true);
  fake.files.set(`/cfg/boosts/${first.id}/notes.txt`, "mine");
  await assert.rejects(() => engine.undo(), /changed outside the panel/);
  assert.equal(fake.files.get(`/cfg/boosts/${first.id}/notes.txt`), "mine");
});

test("undo leaves outside edits alone and keeps a step it could not try", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const { id } = await engine.newBoostForUrl("https://a.example/");
  const css = `/cfg/boosts/${id}/styles.css`;
  await engine.edit(id, { tint: "#f7f1e3" });
  await engine.edit(id, { css: "a{}" });

  // Same field edited since: refused, and that step is dropped.
  fake.files.set(css, "mine{}");
  await assert.rejects(() => engine.undo(), /custom CSS.*changed outside the panel/);
  assert.equal(fake.files.get(css), "mine{}");

  // Unreadable file: nothing changes and the step stays.
  const json = `/cfg/boosts/${id}/boost.json`;
  const good = fake.files.get(json)!;
  fake.files.set(json, "{bad");
  await assert.rejects(() => engine.undo(), /not valid JSON/);
  assert.equal(engine.canUndo(), true);
  fake.files.set(json, good);

  // A different field: undone, with the outside edit kept.
  assert.equal((await engine.undo())?.what, "tint");
  assert.equal(engine.get(id)?.tint, null);
  assert.equal(fake.files.get(css), "mine{}");
});

const zapOf = (selector: string) => ({ selector, relatedSelector: null, useRelated: false, relatedCount: 0, label: selector });

test("startPick reloads the tab only after Ardia has loaded the picker", async () => {
  const fake = fakeHost();
  let ready: (() => void) | null = null;
  fake.host.onScriptsReady = (listener) => {
    ready = listener;
    return () => {
      ready = null;
    };
  };
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  const starting = engine.startPick(boost.id, "zap");
  assert.ok(fake.scripts.has(resident));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(fake.reloads, []);
  ready!();
  await starting;
  assert.deepEqual(fake.reloads, ["tab-1"]);
  assert.equal(ready, null);
  engine.stopPick();
});

test("zapping several elements registers nothing until the pick ends", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.edit(boost.id, { zaps: [zapOf(".old")] });
  await engine.startPick(boost.id, "zap");
  engine.pickerReady();
  const css = () => fake.styles.get(`boost-${boost.id}-style`)?.css ?? "";
  const before = css();
  await engine.addZap(boost.id, zapOf(".one"));
  await engine.addZap(boost.id, zapOf(".two"));
  assert.equal(css(), before);
  assert.ok(engine.pendingPick());
  assert.deepEqual(fake.broadcasts.at(-1), {
    topic: "boosts:pick-applied",
    payload: { mode: "zap", boostId: boost.id, selectors: [".old", ".one", ".two"], added: 2 },
  });
  await engine.undo();
  assert.ok(engine.pendingPick());
  assert.deepEqual((fake.broadcasts.at(-1)!.payload as { selectors: string[] }).selectors, [".old", ".one"]);
  engine.endPick();
  assert.match(css(), /\.old \{/);
  assert.match(css(), /\.one \{/);
  assert.doesNotMatch(css(), /\.two \{/);
});

test("any other change ends the pick and applies at once", async () => {
  const fake = fakeHost();
  noResident(fake);
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  let done = 0;
  engine.onPickDone(() => done++);
  await engine.startPick(boost.id, "zap");
  await engine.addZap(boost.id, zapOf(".one"));
  await engine.edit(boost.id, { scale: 120 });
  assert.equal(engine.pendingPick(), null);
  assert.equal(done, 1);
  assert.equal(fake.scripts.has("boosts-picker"), false);
  const css = fake.styles.get(`boost-${boost.id}-style`)!.css;
  assert.match(css, /\.one \{/);
  assert.match(css, /zoom: 1\.2/);

  await engine.startPick(boost.id, "zap");
  await engine.addZap(boost.id, zapOf(".two"));
  await engine.remove(boost.id);
  assert.equal(engine.pendingPick(), null);
  assert.equal(fake.styles.has(`boost-${boost.id}-style`), false);
});

test("a picker that never loads is retried once, then reported", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = fakeHost();
  const notes: string[] = [];
  fake.host.notify = async (_title, body) => {
    notes.push(body);
  };
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.startPick(boost.id, "zap");
  t.mock.timers.tick(6000);
  assert.deepEqual(fake.reloads, ["tab-1", "tab-1"]);
  assert.deepEqual(notes, []);
  t.mock.timers.tick(6000);
  assert.equal(engine.pendingPick(), null);
  assert.match(notes[0], /did not load on www\.wikipedia\.org/);

  await engine.startPick(boost.id, "zap");
  engine.pickerReady();
  t.mock.timers.tick(20000);
  assert.equal(fake.reloads.length, 3);
  assert.ok(engine.pendingPick());
  engine.stopPick();
});

test("startPick refuses a boost that is off", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  await engine.edit(boost.id, { enabled: false });
  await assert.rejects(() => engine.startPick(boost.id, "zap"), /is off\. Turn it on/);
  assert.equal(fake.scripts.has("boosts-picker"), false);
});

test("zaps go in a layer that is declared first on every zapped site", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  assert.equal(fake.scripts.has("boosts-layers-0"), false);
  await engine.edit(boost.id, { zaps: [zapOf(".one")] });
  const script = fake.scripts.get("boosts-layers-0")!;
  assert.deepEqual(script.matches, boost.matches);
  assert.equal(script.runAt, "document_start");
  assert.match(script.code, /@layer ardia-boosts-zap, ardia-boosts-rules;/);
  assert.match(fake.styles.get(`boost-${boost.id}-style`)!.css, /@layer ardia-boosts-zap \{\n\.one \{\n  display: none !important;/);
  await engine.setAllOff(true);
  assert.equal(fake.scripts.has("boosts-layers-0"), false);
  await engine.setAllOff(false);
  assert.ok(fake.scripts.has("boosts-layers-0"));
  await engine.remove(boost.id);
  assert.equal(fake.scripts.has("boosts-layers-0"), false);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const topics = (fake: ReturnType<typeof fakeHost>) => fake.broadcasts.map((entry) => entry.topic);
const lastPayload = <T>(fake: ReturnType<typeof fakeHost>, topic: string) =>
  [...fake.broadcasts].reverse().find((entry) => entry.topic === topic)?.payload as T;

async function wikipediaBoost(fake = fakeHost()) {
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  return { fake, engine, boost };
}

test("unpick takes back only this pick's zaps, newest first, without registering", async () => {
  const { fake, engine, boost } = await wikipediaBoost();
  await engine.edit(boost.id, { zaps: [zapOf(".old")] });
  await engine.startPick(boost.id, "zap");
  let registrations = 0;
  const count = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    registrations += 1;
    return fn(...args);
  };
  fake.host.registerStyle = count(fake.host.registerStyle);
  fake.host.updateStyle = count(fake.host.updateStyle!);
  fake.host.registerScript = count(fake.host.registerScript);
  fake.host.unregisterScript = count(fake.host.unregisterScript);
  await engine.addZap(boost.id, zapOf(".one"));
  await engine.addZap(boost.id, zapOf(".two"));
  assert.equal((await engine.unpick())?.selector, ".two");
  assert.deepEqual(lastPayload(fake, "boosts:pick-applied"), {
    mode: "zap",
    boostId: boost.id,
    selectors: [".old", ".one"],
    added: 1,
    restored: ".two",
  });
  assert.equal((await engine.unpick())?.selector, ".one");
  assert.equal(await engine.unpick(), null);
  assert.deepEqual(engine.get(boost.id)!.zaps.map((zap) => zap.selector), [".old"]);
  assert.equal(registrations, 0);
  assert.ok(engine.pendingPick());
  engine.endPick();
  // Back where it started, so there is nothing to apply.
  assert.equal(registrations, 0);
  // It is recorded as an ordinary change.
  await engine.undo();
  assert.deepEqual(engine.get(boost.id)!.zaps.map((zap) => zap.selector), [".old", ".one"]);
});

test("restoring from the panel tells the picker even when nothing else differs, and older zaps end the pick", async () => {
  const { fake, engine, boost } = await wikipediaBoost();
  await engine.edit(boost.id, { zaps: [zapOf(".old")] });
  await engine.startPick(boost.id, "zap");
  await engine.addZap(boost.id, zapOf(".one"));
  await engine.edit(boost.id, { zaps: [zapOf(".old")] });
  assert.deepEqual(lastPayload<{ selectors: string[] }>(fake, "boosts:pick-applied").selectors, [".old"]);
  assert.ok(engine.pendingPick());
  await engine.edit(boost.id, { zaps: [] });
  assert.equal(engine.pendingPick(), null);
  assert.equal(fake.styles.has(`boost-${boost.id}-style`), false);
});

test("element rules get the layer script on their sites", async () => {
  const { fake, engine, boost } = await wikipediaBoost();
  await engine.addRule(boost.id, { selector: ".card", candidates: [".card"], declarations: ["color: red !important;"], label: "card" });
  assert.deepEqual(fake.scripts.get("boosts-layers-0")?.matches, boost.matches);
  await engine.edit(boost.id, { rules: [] });
  assert.equal(fake.scripts.has("boosts-layers-0"), false);
});

test("quick style edits are coalesced, capped, and keep the last value", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const { fake, engine, boost } = await wikipediaBoost();
  const id = `boost-${boost.id}-style`;
  await engine.edit(boost.id, { css: "a { order: 0 }" });
  assert.equal(fake.styleUpdates.length, 0);
  for (let i = 1; i <= 8; i++) await engine.edit(boost.id, { css: `a { order: ${i} }` });
  // The first goes at once, the rest wait for a pause.
  assert.equal(fake.styleUpdates.length, 1);
  t.mock.timers.tick(200);
  assert.equal(fake.styleUpdates.length, 2);
  assert.match(fake.styles.get(id)!.css, /order: 8/);

  // A drag that never pauses still shows.
  t.mock.timers.tick(1000);
  fake.styleUpdates.length = 0;
  for (let i = 0; i < 30; i++) {
    await engine.edit(boost.id, { css: `b { order: ${i} }` });
    t.mock.timers.tick(100);
  }
  assert.ok(fake.styleUpdates.length >= 4 && fake.styleUpdates.length <= 6, `${fake.styleUpdates.length}`);
  t.mock.timers.tick(200);
  assert.match(fake.styles.get(id)!.css, /order: 29/);
});

test("a waiting style is flushed by a pick and dropped by disable, delete and all off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const { fake, engine, boost } = await wikipediaBoost();
  const id = `boost-${boost.id}-style`;
  const waiting = async (value: number) => {
    await engine.edit(boost.id, { enabled: true, css: `a { order: ${value}0 }` });
    await engine.edit(boost.id, { css: `a { order: ${value}1 }` });
    await engine.edit(boost.id, { css: `a { order: ${value}2 }` });
    assert.doesNotMatch(fake.styles.get(id)!.css, new RegExp(`order: ${value}2`));
  };
  await waiting(1);
  // The flush reloads the extension, so no live picker is asked for.
  fake.page.connected = 1;
  const asked = topics(fake).length;
  assert.equal((await engine.startPick(boost.id, "zap")).reloaded, true);
  assert.match(fake.styles.get(id)!.css, /order: 12/);
  assert.equal(topics(fake).slice(asked).includes("boosts:pick-probe"), false);
  engine.stopPick();

  for (const [value, stop] of [
    [2, () => engine.edit(boost.id, { enabled: false })],
    [3, () => engine.setAllOff(true)],
    [4, () => engine.remove(boost.id)],
  ] as const) {
    await waiting(value);
    await stop();
    t.mock.timers.tick(2000);
    assert.equal(fake.styles.has(id), false, `case ${value}`);
    if (value === 3) await engine.setAllOff(false);
    t.mock.timers.tick(2000);
  }
});

test("an unknown style id falls back to registering it, also for a waiting update", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const { fake, engine, boost } = await wikipediaBoost();
  const id = `boost-${boost.id}-style`;
  for (const value of [0, 1, 2]) await engine.edit(boost.id, { css: `a { order: ${value} }` });
  fake.styles.delete(id);
  t.mock.timers.tick(200);
  assert.match(fake.styles.get(id)!.css, /order: 2/);
});

test("an unchanged script is not registered again", async () => {
  const fake = fakeHost();
  const registered: string[] = [];
  const register = fake.host.registerScript;
  fake.host.registerScript = (script) => {
    registered.push(script.id);
    return register(script);
  };
  const { engine, boost } = await wikipediaBoost(fake);
  const script = `boost-${boost.id}-script`;
  const count = (id: string) => registered.filter((entry) => entry === id).length;
  await engine.edit(boost.id, { js: "boost.send('a')" });
  await engine.edit(boost.id, { scale: 120 });
  await engine.edit(boost.id, { scale: 130 });
  assert.equal(count(script), 1);
  assert.equal(count("boosts-resident-0"), 1);
  await engine.edit(boost.id, { world: "MAIN" });
  await engine.edit(boost.id, { js: "boost.send('b')" });
  assert.equal(count(script), 3);
});

test("edits with one merge key make one undo step", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const { engine, boost } = await wikipediaBoost();
  const scale = (value: number, merge?: string) => engine.edit(boost.id, { scale: value }, merge ? { merge } : {});
  const now = () => engine.get(boost.id)!.scale;
  await scale(105, "scale");
  t.mock.timers.tick(1400);
  await scale(110, "scale");
  t.mock.timers.tick(1400);
  await scale(115, "scale");
  t.mock.timers.tick(1600);
  await scale(120, "scale");
  await engine.undo();
  assert.equal(now(), 115);
  await engine.undo();
  assert.equal(now(), 100);
  await engine.redo();
  assert.equal(now(), 115);
  // Undo, redo and other changes all break the run.
  await scale(125, "scale");
  await scale(130, "hue");
  await scale(135);
  await scale(140, "hue");
  await engine.undo();
  assert.equal(now(), 135);
  await engine.undo();
  assert.equal(now(), 130);
  await engine.undo();
  assert.equal(now(), 125);
  await engine.undo();
  assert.equal(now(), 115);
});

test("resident pickers follow the enabled boosts' sites, two scripts at most", async () => {
  const { fake, engine, boost } = await wikipediaBoost();
  assert.deepEqual(fake.scripts.get("boosts-resident-0")?.matches, boost.matches);
  await engine.setAllOff(true);
  assert.equal(fake.scripts.has("boosts-resident-0"), false);
  await engine.setAllOff(false);
  assert.ok(fake.scripts.has("boosts-resident-0"));
  await engine.edit(boost.id, { enabled: false });
  assert.equal(fake.scripts.has("boosts-resident-0"), false);
  await engine.edit(boost.id, { enabled: true });
  for (let n = 0; n < 9; n++) {
    await engine.upsert({
      ...boost,
      id: `many-${n}`,
      name: `Many ${n}`,
      matches: Array.from({ length: 8 }, (_, i) => `*://site${n}-${i}.example.com/*`),
    });
  }
  const resident = [...fake.scripts.values()].filter((script) => script.id.startsWith("boosts-resident-"));
  assert.deepEqual(resident.map((script) => script.matches.length), [32, 32]);
  // A boost past the cap registers a picker of its own.
  await engine.edit(boost.id, { matches: ["*://www.wikipedia.org/*"] });
  assert.equal(
    [...fake.scripts.values()].some((script) => script.id.startsWith("boosts-resident-") && script.matches.includes("*://www.wikipedia.org/*")),
    false,
  );
  await engine.startPick(boost.id, "zap");
  assert.ok(fake.scripts.has("boosts-picker"));
  engine.stopPick();
});

test("a live resident picker starts the pick without a reload, again and again", async () => {
  const { fake, engine, boost } = await wikipediaBoost();
  fake.page.connected = 1;
  let changes = 0;
  const register = fake.host.registerScript;
  fake.host.registerScript = (script) => {
    changes += 1;
    return register(script);
  };
  fake.host.unregisterScript = () => {
    changes += 1;
    return true;
  };
  for (const round of [1, 2]) {
    const starting = engine.startPick(boost.id, "zap");
    await tick();
    const probe = lastPayload<{ request: string; url: string }>(fake, "boosts:pick-probe");
    assert.equal(probe.url, "https://www.wikipedia.org/wiki/Boost");
    engine.pickerAlive({ request: "stale", id: "other" });
    engine.pickerAlive({ request: probe.request, id: `page-${round}` });
    engine.pickerAlive({ request: probe.request, id: "second-tab" });
    assert.deepEqual(await starting, { tabId: "tab-1", host: "www.wikipedia.org", reloaded: false });
    assert.equal(lastPayload<{ to: string }>(fake, "boosts:pick-start").to, `page-${round}`);
    engine.stopPick();
  }
  assert.equal(topics(fake).filter((topic) => topic === "boosts:pick-start").length, 2);
  assert.deepEqual(fake.reloads, []);
  assert.equal(changes, 0);
});

test("no answer to the probe reloads the tab, and only that tab's page is started", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fake, engine, boost } = await wikipediaBoost();
  fake.page.connected = 3;
  const starting = engine.startPick(boost.id, "zap");
  await tick();
  assert.deepEqual(fake.reloads, []);
  t.mock.timers.tick(400);
  assert.equal((await starting).reloaded, true);
  assert.deepEqual(fake.reloads, ["tab-1"]);
  const href = "https://www.wikipedia.org/wiki/Boost";
  const starts = () => fake.broadcasts.filter((entry) => entry.topic === "boosts:pick-start").map((entry) => entry.payload);
  engine.pickerReady({ id: "other-page", href: "https://www.wikipedia.org/wiki/Other", visible: true });
  engine.pickerReady({ id: "background", href, visible: false });
  assert.deepEqual(starts(), []);
  engine.pickerReady({ id: "target", href: `${href}#History`, visible: true });
  // Its second announcement is ignored.
  engine.pickerReady({ id: "target", href: `${href}#History`, visible: true });
  assert.deepEqual(starts(), [{ mode: "zap", url: `${href}#History`, to: "target" }]);
  // Loaded, so no retry. A reload by the user gets a new page, which starts.
  t.mock.timers.tick(20000);
  assert.equal(fake.reloads.length, 1);
  engine.pickerReady({ id: "reloaded", href, visible: true });
  assert.equal(starts().length, 2);
  engine.stopPick();
});

test("checkZaps returns each call its own counts, or null when no page answers", async (t) => {
  const { fake, engine, boost } = await wikipediaBoost();
  const url = "https://www.wikipedia.org/wiki/Boost";
  assert.deepEqual(await engine.checkZaps(boost.id, url), {});
  assert.equal(await engine.checkZaps("missing", url), null);
  await engine.edit(boost.id, { zaps: [zapOf(".one"), { ...zapOf("#two"), relatedSelector: ".related", useRelated: true }] });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = engine.checkZaps(boost.id, url);
  const second = engine.checkZaps(boost.id, url);
  const sent = fake.broadcasts.filter((entry) => entry.topic === "boosts:zap-check").map((entry) => entry.payload as { request: string; url: string; selectors: string[] });
  assert.deepEqual(sent[0].selectors, [".one", ".related"]);
  assert.equal(sent[0].url, url);
  assert.notEqual(sent[0].request, sent[1].request);
  engine.zapCounts({ request: sent[1].request, counts: { ".one": 2 } });
  engine.zapCounts({ request: sent[0].request, counts: { ".one": 1, ".related": 4, ".extra": 9 } });
  assert.deepEqual(await second, { ".one": 2, ".related": 0 });
  assert.deepEqual(await first, { ".one": 1, ".related": 4 });
  const silent = engine.checkZaps(boost.id, url);
  t.mock.timers.tick(500);
  assert.equal(await silent, null);
});

test("the page is only wrapped on Ardia versions that keep it", () => {
  for (const version of ["0.2.53-nightly.8", "0.2.53-nightly.12", "0.2.53", "v0.2.54-nightly.1", "0.3.0", "1.0.0"]) {
    assert.equal(keepsWrappedPage(version), true, version);
  }
  for (const version of ["0.2.53-nightly.7", "0.2.52", "0.1.99", "0.2.53-dev", "0.2.53-beta.9", "", "unknown"]) {
    assert.equal(keepsWrappedPage(version), false, version);
  }
});

function wrapHost(version = "0.2.53-nightly.8") {
  const fake = fakeHost();
  fake.storage.set("boosts.settings.v1", { panel: "tab" });
  fake.host.ardiaVersion = async () => version;
  fake.tabs.push({ id: "tab-3", windowId: "win-2", profile: "default", url: "https://example.org/", title: "Org", favicon: null, active: true });
  const mounts = () => [...fake.slots.values()].map((slot) => `${slot.slot}:${slot.mode}:${slot.key}`);
  // Shows another tab of win-1, as clicking it does.
  const show = async (engine: ReturnType<typeof createEngine>, id: string) => {
    for (const tab of fake.tabs) if (tab.windowId === "win-1") tab.active = tab.id === id;
    fake.setActiveTabIndex(fake.tabs.findIndex((tab) => tab.id === id));
    await engine.syncWindowPanels({ checkClosed: false });
  };
  return { fake, mounts, show };
}

test("each tab opens, keeps, and closes its own panel", async () => {
  const { fake, mounts, show } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelStyle(), "tab");
  assert.equal(await engine.togglePanel(), true);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);
  assert.equal(fake.docks.size + fake.splits.size + fake.closedTabs.length, 0);
  const [handle, slot] = [...fake.slots.entries()][0];
  const first = slot.props as { mode: string; windowId: string; tabId: string; mountId: number };
  assert.deepEqual([first.mode, first.windowId, first.tabId], ["tab", "win-1", "tab-1"]);

  // Switching tabs opens nothing and leaves the first panel mounted as it was.
  await show(engine, "tab-2");
  assert.deepEqual([...fake.slots.keys()], [handle]);
  assert.equal(engine.isMountLive(first.mountId), true);
  assert.equal(await engine.togglePanel(), true);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1", "content.root:wrap:tab-2"]);
  await show(engine, "tab-1");
  assert.equal(fake.slots.size, 2);
  assert.ok(fake.slots.has(handle));

  // Opening where there is one already, or changing sides, mounts nothing new.
  const before = [...fake.slots.keys()];
  assert.equal(await engine.openPanel("win-1"), true);
  assert.equal(await engine.setSidebarSide("left", "win-1"), true);
  assert.deepEqual([...fake.slots.keys()], before);

  // The shortcut and the Close button each close one tab's panel.
  assert.equal(await engine.togglePanel(), false);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-2"]);
  assert.equal(engine.isMountLive(first.mountId), false);
  await engine.openPanel("win-2");
  const second = [...fake.slots.values()][0].props as { mountId: number };
  assert.equal(await engine.closePanel("win-1", second.mountId), true);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-3"]);

  // Closing a tab ends its panel.
  await fake.host.closeTab!("tab-3");
  await engine.syncWindowPanels({ checkClosed: true });
  assert.deepEqual(mounts(), []);
  assert.equal(engine.panelOpen(), false);
});

test("a tab's panel goes with the tab to another window", async () => {
  const { fake, mounts } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  fake.tabs[0].windowId = "win-2";
  await engine.syncWindowPanels({ checkClosed: true });
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);
  assert.deepEqual(engine.openWindowIds(), ["win-2"]);
});

test("a tab's panel picks and pops out for its own tab, not the active one", async () => {
  const { fake, mounts, show } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/");
  await engine.openPanel("win-1");
  await show(engine, "tab-2");
  await engine.openPanel("win-1");
  assert.equal((await engine.startPick(boost.id, "zap", "win-1", "tab-1")).tabId, "tab-1");
  engine.endPick();
  assert.equal(await engine.popOut("win-1", "tab-1"), true);
  assert.equal(engine.isPopped("win-1"), true);
  assert.deepEqual(mounts().filter((mount) => mount.startsWith("content")), ["content.root:wrap:tab-2"]);
  const props = [...fake.slots.values()].find((slot) => slot.slot === "page.root")!.props as { mode: string; tabId: string };
  assert.deepEqual([props.mode, props.tabId], ["popout", "tab-1"]);
  // Commands from the focused pop-out act on its tab.
  assert.equal(engine.commandTarget()?.id, "tab-1");
  // Docking puts it back in the tab it came from.
  assert.equal(await engine.dockBack("win-1", "tab-1"), true);
  assert.equal(engine.isPopped("win-1"), false);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-2", "content.root:wrap:tab-1"]);
});

test("a tab's pop-out stays with its tab and leaves the others free", async () => {
  const { fake, mounts, show } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/");
  await engine.openPanel("win-1");
  assert.equal(await engine.popOut("win-1", "tab-1"), true);
  assert.deepEqual(mounts().filter((mount) => mount.startsWith("content")), []);

  // Another tab opens its own panel, or its own pop-out, next to it.
  await show(engine, "tab-2");
  assert.equal(await engine.togglePanel("win-1"), true);
  assert.equal(await engine.popOut("win-1", "tab-2"), true);
  assert.equal(fake.openedWindows.length, 2);
  assert.equal(fake.slots.size, 2);

  // Opening for a tab that is already popped out adds nothing.
  assert.equal(await engine.openPanel("win-1", "tab-1"), true);
  assert.equal(fake.slots.size, 2);

  // A pick from it shows its tab first.
  await engine.startPick(boost.id, "zap", "win-1", "tab-1");
  assert.equal(fake.focusedTabs.at(-1), "tab-1");
  engine.endPick();

  // The shortcut in its tab docks it there.
  await show(engine, "tab-1");
  assert.equal(await engine.togglePanel("win-1"), false);
  assert.deepEqual(mounts().filter((mount) => mount.startsWith("content")), ["content.root:wrap:tab-1"]);
  assert.equal(fake.slots.size, 2);

  // Closing a tab closes its pop-out.
  await fake.host.closeTab!("tab-2");
  await engine.syncWindowPanels({ checkClosed: true });
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);
  assert.equal(engine.isPopped(), false);
});

test("a tab's pop-out docks into whichever style is set by then", async () => {
  for (const style of ["dock", "split"] as const) {
    const { fake, mounts } = wrapHost();
    const engine = createEngine(fake.host);
    await engine.init();
    await engine.openPanel("win-1");
    await engine.popOut("win-1", "tab-1");
    assert.equal(await engine.setPanelStyle(style, "win-1"), true);
    assert.equal(engine.isPopped("win-1"), true);
    assert.equal(await engine.dockBack("win-1", "tab-1"), true);
    assert.equal(engine.isPopped(), false);
    assert.equal(style === "dock" ? fake.docks.size : fake.splits.size, 1);
    assert.equal(mounts().length, style === "dock" ? 0 : 1);
  }
});

test("a panel that cannot open in a tab leaves the others alone", async () => {
  const { fake, mounts, show } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  await show(engine, "tab-2");
  fake.host.registerSlot = async () => {
    throw new Error("no");
  };
  assert.equal(await engine.openPanel("win-1"), false);
  assert.match(engine.lastPanelError(), /Could not open/);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);
});

test("the panel style saved by 0.1.31 still opens beside the page", async () => {
  const { fake } = wrapHost();
  fake.storage.set("boosts.settings.v1", { panel: "window" });
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelStyle(), "tab");
});

test("the panel moves between the tab style and every other place", async () => {
  const { fake, mounts } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel("win-1");
  await engine.openPanel("win-2");

  assert.equal(await engine.setPanelStyle("split", "win-1"), true);
  assert.equal(fake.splits.size, 1);
  assert.equal(mounts().filter((mount) => mount.startsWith("content.root")).length, 0);
  assert.equal(await engine.setPanelStyle("tab", "win-1"), true);
  assert.equal(fake.splits.size, 0);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);

  assert.equal(await engine.setPanelStyle("dock", "win-1"), true);
  assert.equal(fake.docks.size, 1);
  assert.deepEqual(mounts(), []);
  assert.equal(await engine.setPanelStyle("tab", "win-1"), true);
  assert.equal(fake.docks.size, 0);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);

  assert.equal(await engine.popOut("win-1", "tab-1"), true);
  assert.equal(engine.isPopped("win-1"), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(await engine.dockBack("win-1", "tab-1"), true);
  assert.equal(engine.isPopped("win-1"), false);
  assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);
});

test("changing the style from a tab that is not active moves that tab's panel", async () => {
  for (const style of ["split", "dock"] as const) {
    const { fake, mounts, show } = wrapHost();
    const engine = createEngine(fake.host);
    await engine.init();
    await engine.openPanel("win-1");
    assert.deepEqual(mounts(), ["content.root:wrap:tab-1"]);
    await show(engine, "tab-2");

    assert.equal(await engine.setPanelStyle(style, "win-1", "tab-1"), true);
    assert.equal(engine.panelStyle(), style);
    assert.deepEqual(mounts().filter((mount) => mount.startsWith("content.root")), []);
    assert.equal(style === "dock" ? fake.docks.size : fake.splits.size, 1);
  }
});

test("an older Ardia falls back to the dock and refuses the tab style", async () => {
  for (const version of ["0.2.53-nightly.7", ""]) {
    const { fake, mounts } = wrapHost(version);
    const engine = createEngine(fake.host);
    await engine.init();
    assert.equal(engine.canWrapPage(), false);
    assert.equal(engine.panelStyle(), "dock");
    await engine.openPanel("win-1");
    assert.equal(fake.docks.size, 1);
    assert.equal(await engine.setPanelStyle("tab", "win-1"), false);
    assert.match(engine.lastPanelError(), /nightly\.8/);
    assert.equal(fake.docks.size, 1);
    assert.deepEqual(mounts(), []);
    // The choice is kept for when Ardia is updated.
    assert.equal(engine.settings().panel, "tab");
  }
});

test("the tab panels' width is saved and kept within limits", async () => {
  const { fake } = wrapHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelWidth(), 360);
  await engine.setPanelWidth(5000);
  const next = createEngine(fake.host);
  await next.init();
  assert.equal(next.panelWidth(), 640);
});
