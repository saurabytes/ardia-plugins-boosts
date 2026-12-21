import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, type Host, type ScriptRegistration, type StyleRegistration, type TabLike } from "../src/engine.ts";

function fakeHost() {
  const files = new Map<string, string>();
  const dirs = new Set<string>(["/cfg", "/home", "/home/Library/Application Support/Arc/boosts"]);
  const storage = new Map<string, unknown>();
  const styles = new Map<string, StyleRegistration>();
  const scripts = new Map<string, ScriptRegistration>();
  const siteThemes = new Map<string, unknown>();
  const reloads: string[] = [];
  const broadcasts: { topic: string; payload: unknown }[] = [];
  const watched = new Map<number, { path: string; onChange: (path: string) => void }>();
  const styleUpdates: { id: string; css: string }[] = [];
  const docks = new Map<number, { id: string; title: string; edge: string; view: string }>();
  const slots = new Map<number, { slot: string; key?: string; mode?: string; view: string; export?: string; props?: unknown }>();
  let nextHandle = 100;
  let nextWatch = 1;
  let activeTabIndex = 0;
  const tabs: TabLike[] = [
    { id: "tab-1", windowId: "win-1", url: "https://www.wikipedia.org/wiki/Boost", title: "Boost", favicon: null, active: true },
    { id: "tab-2", windowId: "win-1", url: "https://example.com/", title: "Example", favicon: null, active: false },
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
    broadcast: (topic, payload) => {
      broadcasts.push({ topic, payload });
      return 1;
    },
    notify: async () => {},
    registerSlot: async (options) => {
      slots.set(nextHandle, options);
      return nextHandle++;
    },
    registerDock: async (options) => {
      docks.set(nextHandle, options);
      return nextHandle++;
    },
    unregisterMount: async (handle) => docks.delete(handle) || slots.delete(handle),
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
    docks,
    slots,
    watched,
    styleUpdates,
    tabs,
    setActiveTabIndex: (index: number) => {
      activeTabIndex = index;
    },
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
  assert.equal(fake.scripts.size, 1);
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

test("startPick registers the picker and reloads the active tab", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const boost = await engine.newBoostForUrl("https://www.wikipedia.org/wiki/Boost");
  const started = await engine.startPick(boost.id, "zap");
  assert.equal(started.tabId, "tab-1");
  assert.ok(fake.scripts.has("boosts-picker"));
  assert.deepEqual(fake.reloads, ["tab-1"]);
  assert.equal(fake.broadcasts[0].topic, "boosts:pick-start");
  engine.stopPick();
  assert.equal(fake.scripts.has("boosts-picker"), false);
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

test("Arc import reads extension folders and dedupes", async () => {
  const fake = fakeHost();
  const arcFolder = "/home/Library/Application Support/Arc/boosts/abc123";
  fake.dirs.add(arcFolder);
  fake.files.set(
    `${arcFolder}/manifest.json`,
    JSON.stringify({
      name: "Calm Example",
      content_scripts: [{ matches: ["https://example.com/*"], css: ["styles.css"], js: ["script.js"] }],
    }),
  );
  fake.files.set(`${arcFolder}/styles.css`, "body { background: #fafafa; }");
  fake.files.set(`${arcFolder}/script.js`, "console.log('arc');");

  const engine = createEngine(fake.host);
  await engine.init();
  const first = await engine.importFromArc();
  assert.deepEqual(first.imported, ["Calm Example"]);
  const imported = engine.list().find((boost) => boost.name === "Calm Example");
  assert.ok(imported);
  assert.match(imported.css, /#fafafa/);
  assert.match(imported.js, /console\.log/);

  const second = await engine.importFromArc();
  assert.deepEqual(second.imported, []);
  assert.match(second.skipped[0], /already imported/);
});

test("panel stays closed on init and toggles open and closed on demand", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelOpen(), false);
  assert.equal(fake.docks.size, 0);
  assert.equal(fake.slots.size, 0);
  assert.equal(engine.panelOpens(), 0);

  assert.equal(await engine.togglePanel(), true);
  assert.equal(engine.panelOpen(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "content.root");
  assert.equal([...fake.slots.values()][0].mode, "wrap");
  assert.equal([...fake.slots.values()][0].key, "tab-1");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).windowId, "win-1");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).popped, false);

  assert.equal(await engine.togglePanel(), false);
  assert.equal(engine.panelOpen(), false);
  assert.equal(fake.slots.size, 0);

  assert.equal(await engine.togglePanel(), true);
  assert.equal(fake.slots.size, 1);

  assert.equal(await engine.closePanel(), true);
  assert.equal(await engine.closePanel(), true);
  assert.equal(await engine.openPanel(), true);
  assert.equal(await engine.openPanel(), true);
  assert.equal(fake.slots.size, 1);
  // Opens counter only moves on closed -> open transitions (panel uses it
  // to auto-select the current site's boost on reopen).
  assert.equal(engine.panelOpens(), 3);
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

test("popOut floats the panel inside content.root wrap; dockBack returns it to the window side panel", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(fake.slots.size, 0);
  assert.equal(engine.isPopped(), false);

  assert.equal(await engine.openPanel(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal(engine.isPopped(), false);

  assert.equal(await engine.popOut(), true);
  assert.equal(engine.isPopped(), true);
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "content.root");
  assert.equal([...fake.slots.values()][0].mode, "wrap");
  assert.equal([...fake.slots.values()][0].key, "tab-1");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).windowId, "win-1");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).popped, true);

  // Toggle while popped docks back instead of closing.
  const opensBefore = engine.panelOpens();
  assert.equal(await engine.togglePanel(), false);
  assert.equal(engine.isPopped(), false);
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "content.root");
  assert.equal([...fake.slots.values()][0].mode, "wrap");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).windowId, "win-1");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).popped, false);
  assert.equal(engine.panelOpens(), opensBefore + 1);

  // Pop out again, then dock back explicitly.
  assert.equal(await engine.popOut(), true);
  assert.equal(await engine.dockBack(), true);
  assert.equal(engine.isPopped(), false);
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "content.root");
  assert.equal([...fake.slots.values()][0].mode, "wrap");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).windowId, "win-1");
  assert.equal(([...fake.slots.values()][0].props as { windowId?: string; popped?: boolean }).popped, false);

  // Pop out and close explicitly (including via mountId): leaves zero live slots.
  assert.equal(await engine.popOut(), true);
  const popMountId = ([...fake.slots.values()][0].props as { mountId?: number }).mountId;
  assert.equal(typeof popMountId, "number");
  assert.equal(await engine.closePopped("win-1", popMountId), true);
  assert.equal(fake.slots.size, 0);
  assert.equal(engine.panelOpen(), false);
  assert.equal(engine.isPopped(), false);
});

test("concurrent popOut, tab switches, and closePopped never leak an orphaned mount", async () => {
  const fake = fakeHost();
  const baseRegisterSlot = fake.host.registerSlot;
  fake.host.registerSlot = async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return baseRegisterSlot(options);
  };
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.openPanel();

  // Fire overlapping popOut + tab switch sync + closePopped concurrently.
  const p1 = engine.popOut("win-1");
  fake.tabs[0].active = false;
  fake.tabs[1].active = true;
  const p2 = engine.syncWindowPanels();
  const p3 = engine.closePopped("win-1");
  await Promise.all([p1, p2, p3]);

  assert.equal(fake.slots.size, 0);
  assert.equal(engine.panelOpen("win-1"), false);
  assert.equal(engine.isPopped("win-1"), false);
});

test("panels are scoped per window, follow tab switches, and allow multiple windows simultaneously", async () => {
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

  // Neither window auto-opens on init.
  assert.deepEqual(engine.openWindowIds(), []);
  assert.equal(fake.slots.size, 0);

  // Open Boosts in win-1 only — win-2 stays clean.
  assert.equal(await engine.togglePanel(), true);
  assert.deepEqual(engine.openWindowIds(), ["win-1"]);
  assert.equal(engine.panelOpen("win-1"), true);
  assert.equal(engine.panelOpen("win-2"), false);
  assert.equal(fake.slots.size, 1);

  // Focus win-2 and open Boosts there too: both windows now have independent panels.
  fake.setActiveTabIndex(2);
  assert.equal(await engine.togglePanel(), true);
  assert.deepEqual(engine.openWindowIds().sort(), ["win-1", "win-2"]);
  assert.equal(fake.slots.size, 2);
  const keys = [...fake.slots.values()].map((s) => s.key).sort();
  assert.deepEqual(keys, ["tab-1", "tab-w2"]);

  // Switching tabs inside win-1 moves only win-1's overlay key to tab-2.
  fake.tabs[0].active = false;
  fake.tabs[1].active = true;
  await engine.syncWindowPanels();
  const keysAfterSwitch = [...fake.slots.values()].map((s) => s.key).sort();
  assert.deepEqual(keysAfterSwitch, ["tab-2", "tab-w2"]);

  // Closing win-2's panel leaves win-1's panel open.
  assert.equal(await engine.closePanel("win-2"), true);
  assert.deepEqual(engine.openWindowIds(), ["win-1"]);
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].key, "tab-2");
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

test("sidebar width and side persist and clamp cleanly", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.sidebarWidth(), 340);
  assert.equal(engine.sidebarSide(), "right");

  await engine.setSidebarWidth(480);
  await engine.setSidebarSide("left");
  assert.equal(engine.sidebarWidth(), 480);
  assert.equal(engine.sidebarSide(), "left");

  // Clamps out-of-range widths.
  await engine.setSidebarWidth(9999);
  assert.equal(engine.sidebarWidth(), 640);
  await engine.setSidebarWidth(100);
  assert.equal(engine.sidebarWidth(), 280);
});

test("isMountLive tracks live panel mounts accurately", async () => {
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

test("importFromArc handles custom sourceDir, errors, missing manifests, and partial failures", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();

  // Default folder missing -> helpful Firestore DB hint
  fake.dirs.delete("/home/Library/Application Support/Arc/boosts");
  const missingDefault = await engine.importFromArc();
  assert.match(missingDefault.error ?? "", /import-arc-boosts\.mjs/);

  // Custom sourceDir missing
  const missingCustom = await engine.importFromArc("/custom/missing");
  assert.match(missingCustom.error ?? "", /Folder not found: \/custom\/missing/);

  // Custom sourceDir exists with valid boost, missing manifest, hidden dir, and failing write
  fake.dirs.add("/custom/arc");
  fake.dirs.add("/custom/arc/.hidden");
  fake.dirs.add("/custom/arc/no-manifest");
  fake.dirs.add("/custom/arc/good-boost");
  fake.dirs.add("/custom/arc/bad-write");
  fake.files.set(
    "/custom/arc/good-boost/manifest.json",
    JSON.stringify({ name: "Good Boost", content_scripts: [{ matches: ["https://good.example/*"] }] }),
  );
  fake.files.set(
    "/custom/arc/bad-write/manifest.json",
    JSON.stringify({ name: "Bad Write", content_scripts: [{ matches: ["https://bad.example/*"] }] }),
  );
  const origWrite = fake.host.writeText;
  fake.host.writeText = async (path, text) => {
    if (path.includes("bad-write")) throw new Error("disk full");
    await origWrite(path, text);
  };
  const result = await engine.importFromArc("/custom/arc");
  assert.deepEqual(result.imported, ["Good Boost"]);
  assert.ok(result.skipped.some((s) => s.includes("no-manifest: missing manifest.json")));
  assert.ok(result.skipped.some((s) => s.includes("Bad Write: disk full")));
  assert.ok(!result.skipped.some((s) => s.includes(".hidden")));

  // exists() throws -> returns clean error string
  fake.host.exists = async () => {
    throw new Error("sandbox denied");
  };
  const denied = await engine.importFromArc();
  assert.match(denied.error ?? "", /sandbox denied/);
});

test("startPick registers all boost match patterns and cleans up on reload failure", async () => {
  const fake = fakeHost();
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
  assert.equal(await engine.openPanel(), true);
  assert.equal([...fake.slots.values()][0].key, "tab-1");

  // syncWindowPanels should keep the mount on tab-1, NOT bounce to tab-space-a.
  await engine.syncWindowPanels();
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].key, "tab-1");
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
