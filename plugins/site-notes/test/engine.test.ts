import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, type Host, type TabLike } from "../src/engine.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeHost() {
  const files = new Map<string, string>();
  const dirs = new Set<string>(["/cfg", "/home"]);
  const storage = new Map<string, unknown>();
  const docks = new Map<number, { id: string; title: string; edge: string; view: string }>();
  const opened: string[] = [];
  const openedTabs: string[] = [];
  const notifications: { title: string; body: string }[] = [];
  const watchCallbacks = new Map<number, (path: string) => void>();
  let nextHandle = 100;
  let nextWatch = 1;
  const tabs: TabLike[] = [
    { id: "tab-1", url: "https://app.monarch.com/accounts", title: "Monarch", favicon: null },
    { id: "tab-2", url: "https://example.com/", title: "Example", favicon: null },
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
      files.delete(path);
      dirs.delete(path);
    },
    exists: async (path) => files.has(path) || dirs.has(path),
    watch: async (_path, onChange) => {
      const id = nextWatch++;
      watchCallbacks.set(id, onChange);
      return id;
    },
    unwatch: (id) => {
      watchCallbacks.delete(id);
    },
    openPath: async (path) => {
      opened.push(path);
    },
    activeTab: () => tabs[0],
    listTabs: () => tabs,
    openTab: async (url) => {
      openedTabs.push(url);
    },
    notify: async (title, body) => {
      notifications.push({ title, body });
    },
    registerDock: async (dock) => {
      docks.set(nextHandle, dock);
      return nextHandle++;
    },
    unregisterMount: async (handle) => docks.delete(handle),
  };

  return { host, files, dirs, storage, docks, opened, openedTabs, notifications, watchCallbacks, tabs };
}

test("init defaults to configDir/site-notes, watches it, and keeps the dock closed", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  const result = await engine.init();
  assert.equal(engine.dir(), "/cfg/site-notes");
  assert.ok(fake.dirs.has("/cfg/site-notes"));
  assert.equal(fake.docks.size, 0);
  assert.equal(engine.panelOpens(), 0);
  assert.equal(fake.watchCallbacks.size, 1);
  assert.deepEqual(result.problems, []);
});

test("quickAdd creates <host>.md with frontmatter and appends dated bullets", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();

  const created = await engine.quickAdd("https://www.monarch.com/x", "CSV export hides pending rows");
  assert.equal(created.host, "monarch.com");
  assert.equal(created.filename, "monarch.com.md");
  const text = fake.files.get("/cfg/site-notes/monarch.com.md") ?? "";
  assert.ok(text.includes("host: monarch.com"));
  assert.ok(text.includes("pinned: false"));
  assert.match(text, /- \[\d{4}-\d{2}-\d{2}\] CSV export hides pending rows/);

  const appended = await engine.quickAdd("monarch.com", "Second line");
  assert.ok(appended.body.includes("Second line"));
  assert.equal(engine.list().length, 1);
  await assert.rejects(() => engine.quickAdd("monarch.com", "   "), /empty/);
});

test("save/load round-trips through disk and survives a fresh engine", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("example.com", "Example notes");
  await engine.setBody("example.com", "# Example\n\nBody text.");
  await engine.setTitle("example.com", "Renamed");

  const reloaded = createEngine(fake.host);
  await reloaded.init();
  const note = reloaded.get("www.example.com");
  assert.ok(note);
  assert.equal(note.title, "Renamed");
  assert.equal(note.body, "# Example\n\nBody text.");
  assert.equal(await reloaded.readRaw("example.com"), fake.files.get(note.path));
});

test("resolve returns inherited parent notes and own notes win", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("monarch.com", "Monarch");

  const inherited = engine.resolve("https://app.monarch.com/accounts");
  assert.equal(inherited.kind, "inherited");
  assert.equal(inherited.stored?.host, "monarch.com");

  await engine.createForHost("app.monarch.com", "App");
  const own = engine.resolve("app.monarch.com");
  assert.equal(own.kind, "own");
  assert.equal(own.stored?.host, "app.monarch.com");
  assert.equal(engine.resolve("https://unrelated.example/").kind, "none");
});

test("pin toggling persists and pinned notes sort first", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("a.example");
  await engine.createForHost("b.example");
  const pinned = await engine.togglePin("a.example");
  assert.equal(pinned.pinned, true);
  assert.equal(engine.list()[0].host, "a.example");
  assert.ok((fake.files.get("/cfg/site-notes/a.example.md") ?? "").includes("pinned: true"));
  assert.equal((await engine.togglePin("a.example")).pinned, false);
  await assert.rejects(() => engine.togglePin("missing.example"), /not found/);
});

test("togglePinForActiveTab pins the resolved note, creating one when needed", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  // Active tab is app.monarch.com; no notes yet -> creates + pins own note.
  const created = await engine.togglePinForActiveTab();
  assert.equal(created.host, "app.monarch.com");
  assert.equal(created.pinned, true);
  assert.equal(created.title, "Monarch");
  // Second call toggles the same note off.
  assert.equal((await engine.togglePinForActiveTab()).pinned, false);
});

test("setBody replace and append modes behave", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("example.com");
  await engine.setBody("example.com", "First.", "replace");
  const appended = await engine.setBody("example.com", "Second.", "append");
  assert.equal(appended.body, "First.\n\nSecond.");
  const replaced = await engine.setBody("example.com", "Only.", "replace");
  assert.equal(replaced.body, "Only.");
});

test("delete removes the file and the list entry", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("example.com");
  await engine.remove("example.com");
  assert.equal(engine.get("example.com"), null);
  assert.equal(fake.files.has("/cfg/site-notes/example.com.md"), false);
  await assert.rejects(() => engine.remove("example.com"), /not found/);
});

test("setDir persists, resetDir restores the default, and notes reload", async () => {
  const fake = fakeHost();
  fake.files.set("/vault/notes/example.com.md", "---\nhost: example.com\ntitle: Vault note\n---\n\nFrom the vault.");
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.setDir("/vault/notes/");
  assert.equal(engine.dir(), "/vault/notes");
  assert.equal(engine.get("example.com")?.title, "Vault note");

  const reloaded = createEngine(fake.host);
  await reloaded.init();
  assert.equal(reloaded.dir(), "/vault/notes");
  await reloaded.resetDir();
  assert.equal(reloaded.dir(), "/cfg/site-notes");
  assert.equal(reloaded.list().length, 0);
});

test("folder watch reload picks up external edits after the debounce", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("example.com");
  // Simulate an external editor changing the file, then a watch event.
  fake.files.set(
    "/cfg/site-notes/example.com.md",
    "---\nhost: example.com\ntitle: Edited externally\ncreatedAt: 2026-12-01T00:00:00.000Z\nupdatedAt: 2026-12-16T00:00:00.000Z\npinned: false\n---\n\nNew body.",
  );
  for (const callback of fake.watchCallbacks.values()) callback("/cfg/site-notes/example.com.md");
  await sleep(450);
  assert.equal(engine.get("example.com")?.title, "Edited externally");
  assert.equal(engine.get("example.com")?.body, "New body.");
});

test("pinned notifications are off by default, then once per tab session", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  await engine.createForHost("monarch.com");
  await engine.setPinned("monarch.com", true);

  assert.equal(await engine.checkPinnedNotify(fake.tabs[0]), false);
  assert.equal(fake.notifications.length, 0);

  await engine.setNotifyPinned(true);
  assert.equal(await engine.checkPinnedNotify(fake.tabs[0]), true);
  assert.equal(fake.notifications.length, 1);
  assert.ok(fake.notifications[0].body.includes("Inherited"));
  // Same tab + host again: no repeat. A different tab notifies again.
  assert.equal(await engine.checkPinnedNotify(fake.tabs[0]), false);
  assert.equal(await engine.checkPinnedNotify({ ...fake.tabs[0], id: "tab-9" }), true);
  // Tab close clears its session mark.
  engine.onTabClosed("tab-1");
  assert.equal(await engine.checkPinnedNotify(fake.tabs[0]), true);

  const reloaded = createEngine(fake.host);
  await reloaded.init();
  assert.equal(reloaded.settings().notifyPinned, true);
});

test("panel toggles closed and open with panelOpens counting", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  assert.equal(engine.panelOpen(), false);
  assert.equal(engine.panelOpens(), 0);
  assert.equal(await engine.togglePanel(), true);
  assert.equal(fake.docks.size, 1);
  assert.equal([...fake.docks.values()][0].id, "site-notes.dock");
  assert.equal(engine.panelOpens(), 1);
  assert.equal(await engine.togglePanel(), false);
  assert.equal(fake.docks.size, 0);
  assert.equal(await engine.togglePanel(), true);
  assert.equal(engine.panelOpens(), 2);
});

test("duplicate hosts and hostless files surface as problems", async () => {
  const fake = fakeHost();
  fake.files.set("/cfg/site-notes/example.com.md", "---\nhost: example.com\ntitle: One\n---\n\nA");
  fake.files.set("/cfg/site-notes/copy.md", "---\nhost: example.com\ntitle: Two\n---\n\nB");
  fake.files.set("/cfg/site-notes/.hidden.md", "ignored");
  fake.files.set("/cfg/site-notes/notes.txt", "ignored");
  const engine = createEngine(fake.host);
  const result = await engine.init();
  assert.equal(engine.list().length, 1);
  assert.ok(result.problems.some((problem) => problem.includes("already covers example.com")));
});

test("openSite opens https://host and createForActiveTab uses the tab title", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  await engine.init();
  const note = await engine.createForActiveTab();
  assert.equal(note.host, "app.monarch.com");
  assert.equal(note.title, "Monarch");
  await engine.openSite("app.monarch.com");
  assert.deepEqual(fake.openedTabs, ["https://app.monarch.com"]);
});
