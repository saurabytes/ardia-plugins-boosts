import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, type Host, type ScriptRegistration, type TabLike } from "../src/engine.ts";
import { CAPTURE_ID, TOPIC_CAPTURE_START } from "../src/capture.ts";

function fakeHost(options: { homeDir?: string | null } = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>(["/cfg", "/home"]);
  const storage = new Map<string, unknown>();
  const scripts = new Map<string, ScriptRegistration>();
  const reloads: string[] = [];
  const broadcasts: { topic: string; payload: unknown }[] = [];
  const docks = new Map<number, { id: string; title: string; edge: string; view: string }>();
  const opened: string[] = [];
  let nextHandle = 100;
  const tabs: TabLike[] = [
    { id: "tab-1", url: "https://www.wikipedia.org/wiki/Clip", title: "Clip", favicon: null },
    { id: "tab-2", url: "https://example.com/", title: "Example", favicon: null },
  ];

  const host: Host = {
    storageGet: async (key) => storage.get(key) ?? null,
    storageSet: async (key, value) => {
      storage.set(key, value);
    },
    paths: () => ({
      storageDir: "/storage",
      pluginDir: "/plugin",
      homeDir: options.homeDir === undefined ? "/home" : options.homeDir,
      configDir: "/cfg",
    }),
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
    exists: async (path) => files.has(path) || dirs.has(path),
    openPath: async (path) => {
      opened.push(path);
    },
    registerScript: (script) => {
      scripts.set(script.id, script);
      return script.id;
    },
    unregisterScript: (id) => scripts.delete(id),
    activeTab: () => tabs[0],
    reloadTab: async (tabId) => {
      reloads.push(tabId);
    },
    broadcast: (topic, payload) => {
      broadcasts.push({ topic, payload });
      return 1;
    },
    notify: async () => {},
    registerDock: async (dock) => {
      docks.set(nextHandle, dock);
      return nextHandle++;
    },
    unregisterMount: async (handle) => docks.delete(handle),
  };

  return { host, files, dirs, storage, scripts, reloads, broadcasts, docks, opened, tabs };
}

test("init defaults to ~/Documents/Ardia Clips and keeps the dock closed", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  const result = await engine.init();
  assert.equal(engine.dir(), "/home/Documents/Ardia Clips");
  assert.ok(fake.dirs.has("/home/Documents/Ardia Clips"));
  assert.equal(fake.docks.size, 0);
  assert.equal(engine.panelOpens(), 0);
  assert.deepEqual(result.problems, []);
});

test("default dir falls back to configDir/clips without a homeDir", async () => {
  const fake = fakeHost({ homeDir: null });
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.dir(), "/cfg/clips");
});

test("setDir persists and resetDir restores the default", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.setDir("/vault/clips");
  assert.equal(engine.dir(), "/vault/clips");
  assert.ok(fake.dirs.has("/vault/clips"));

  const reloaded = createEngine(fake.host);
  await reloaded.init();
  assert.equal(reloaded.dir(), "/vault/clips");

  await reloaded.resetDir();
  assert.equal(reloaded.dir(), "/home/Documents/Ardia Clips");
});

test("startCapture registers the capture script, broadcasts, and reloads", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();

  const started = await engine.startCapture("selection");
  assert.equal(started.tabId, "tab-1");
  assert.equal(started.host, "www.wikipedia.org");
  const script = fake.scripts.get(CAPTURE_ID);
  assert.ok(script);
  assert.deepEqual(script.matches, ["*://*.wikipedia.org/*"]);
  assert.equal(script.world, "ISOLATED");
  assert.deepEqual(fake.reloads, ["tab-1"]);
  assert.deepEqual(fake.broadcasts, [{ topic: TOPIC_CAPTURE_START, payload: { mode: "selection" } }]);
  assert.equal(engine.pendingCapture()?.mode, "selection");

  engine.stopCapture();
  assert.equal(engine.pendingCapture(), null);
  assert.equal(fake.scripts.has(CAPTURE_ID), false);
});

test("startCapture refuses non-web tabs", async () => {
  const fake = fakeHost();
  fake.tabs[0] = { id: "tab-1", url: "ardia://settings", title: "Settings", favicon: null };
  const engine = createEngine(fake.host);
  await engine.init();
  await assert.rejects(() => engine.startCapture("page"), /Open a website first/);
});

test("handleCaptured writes markdown, dedupes filenames, and lists newest first", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.startCapture("page");

  const payload = {
    title: "Clip (paper fastener)",
    url: "https://www.wikipedia.org/wiki/Clip",
    selection: "",
    mainText: "A clip is a device.\n\nIt holds paper.",
  };
  const first = await engine.handleCaptured(payload);
  assert.match(first.filename, /^\d{4}-\d{2}-\d{2}-clip-paper-fastener\.md$/);
  const text = fake.files.get(first.path);
  assert.ok(text);
  assert.ok(text.includes("title: Clip (paper fastener)"));
  assert.ok(text.includes("source: www.wikipedia.org"));
  assert.ok(text.includes("A clip is a device."));
  assert.equal(engine.pendingCapture(), null);
  assert.equal(fake.scripts.has(CAPTURE_ID), false);

  const second = await engine.handleCaptured(payload);
  assert.ok(second.filename.endsWith("-2.md"));

  const clips = engine.list();
  assert.equal(clips.length, 2);
  assert.equal(clips[0].title, "Clip (paper fastener)");
  assert.equal(clips[0].source, "www.wikipedia.org");
  assert.ok(clips[0].clipped.length > 0);
});

test("handleCaptured keeps the selection section and rejects bad URLs", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const saved = await engine.handleCaptured({
    title: "Study",
    url: "https://example.com/study",
    selection: "Key finding.",
    mainText: "Body text.",
  });
  const text = fake.files.get(saved.path) ?? "";
  assert.ok(text.includes("## Selection\n\nKey finding."));
  assert.ok(text.includes("## Page text\n\nBody text."));

  await assert.rejects(
    () => engine.handleCaptured({ title: "x", url: "file:///etc/passwd", selection: "", mainText: "" }),
    /did not include a web page URL/,
  );
});

test("panel toggles closed and open with panelOpens counting", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelOpen(), false);
  assert.equal(engine.panelOpens(), 0);

  assert.equal(await engine.togglePanel(), true);
  assert.equal(engine.panelOpen(), true);
  assert.equal(fake.docks.size, 1);
  assert.equal([...fake.docks.values()][0].id, "clipper.dock");
  assert.equal(engine.panelOpens(), 1);

  assert.equal(await engine.togglePanel(), false);
  assert.equal(engine.panelOpen(), false);
  assert.equal(fake.docks.size, 0);

  assert.equal(await engine.togglePanel(), true);
  assert.equal(engine.panelOpen(), true);
  assert.equal(engine.panelOpens(), 2);
});

test("readClip returns the saved markdown", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const saved = await engine.handleCaptured({
    title: "Round Trip",
    url: "https://example.com/rt",
    selection: "",
    mainText: "Hello clips.",
  });
  const text = await engine.readClip(saved.filename);
  assert.ok(text.includes("Hello clips."));
});
