import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, type Host, type ScriptRegistration, type TabLike } from "../src/engine.ts";
import type { NodeTree } from "../src/extract.ts";

function fakeHost() {
  const scripts = new Map<string, ScriptRegistration>();
  const reloads: string[] = [];
  const broadcasts: { topic: string; payload: unknown }[] = [];
  const slots = new Map<number, { slot: string; view: string; export?: string; props?: unknown }>();
  let nextHandle = 100;
  const tabs: TabLike[] = [
    { id: "tab-1", url: "https://news.example.com/story/1", title: "Story", favicon: null },
    { id: "tab-2", url: "https://example.com/", title: "Example", favicon: null },
  ];
  let activeTab: TabLike | null = tabs[0];

  const host: Host = {
    registerScript: (script) => {
      scripts.set(script.id, script);
      return script.id;
    },
    unregisterScript: (id) => scripts.delete(id),
    activeTab: () => activeTab,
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
    unregisterMount: async (handle) => slots.delete(handle),
  };

  return {
    host,
    scripts,
    reloads,
    broadcasts,
    slots,
    tabs,
    setActiveTab(tab: TabLike | null) {
      activeTab = tab;
    },
  };
}

const PARA =
  "The harbour town woke before dawn, and the fishing boats were already moving through the mist toward the open water beyond the breakwater.";

function articlePayloadTree(): NodeTree {
  const article: NodeTree = {
    tag: "article",
    text: `${PARA} A second paragraph follows with more detail about the morning market and the people who work there every day of the week.`,
    linkText: "",
    children: [
      { tag: "p", text: PARA, linkText: "", children: [] },
      { tag: "p", text: "A second paragraph follows with more detail about the morning market and the people who work there every day of the week.", linkText: "", children: [] },
    ],
  };
  return {
    tag: "body",
    text: article.text,
    linkText: "",
    children: [
      { tag: "nav", text: "Home News Sport", linkText: "Home News Sport", children: [] },
      article,
    ],
  };
}

test("toggle opens a session: script registered, tab reloaded, overlay shown loading", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  const result = await engine.toggleForActiveTab();
  assert.equal(result, "opened");
  assert.equal(engine.getState().status, "loading");
  assert.equal(fake.scripts.size, 1);
  const script = [...fake.scripts.values()][0];
  assert.equal(script.id, "reader-extract");
  assert.deepEqual(script.matches, ["*://news.example.com/*"]);
  assert.equal(script.world, "ISOLATED");
  assert.deepEqual(fake.reloads, ["tab-1"]);
  assert.equal(fake.slots.size, 1);
  assert.equal([...fake.slots.values()][0].slot, "content.overlay");
  await engine.close();
});

test("tree then article flow reaches ready and cleans up the script", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();

  engine.handleTree({ title: "The Harbour Town", byline: "By A. Reporter", tree: articlePayloadTree() });
  assert.equal(fake.broadcasts.length, 1);
  assert.equal(fake.broadcasts[0].topic, "reader:pick");
  assert.deepEqual((fake.broadcasts[0].payload as { path: number[] }).path, [1]);

  engine.handleArticle({
    title: "The Harbour Town",
    byline: "By A. Reporter",
    blocks: [
      { kind: "p", text: PARA },
      { kind: "h2", text: "Later that day" },
      { kind: "p", text: "The market closed at noon." },
    ],
  });
  const state = engine.getState();
  assert.equal(state.status, "ready");
  assert.equal(state.article?.title, "The Harbour Town");
  assert.equal(state.article?.blocks.length, 3);
  assert.equal(fake.scripts.size, 0, "extractor script unregistered after extraction");
  assert.equal(fake.slots.size, 1, "overlay stays up while reading");
  await engine.close();
});

test("empty article blocks fall back to tree-derived blocks", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();
  engine.handleTree({ title: "T", byline: "", tree: articlePayloadTree() });
  engine.handleArticle({ title: "T", byline: "", blocks: [] });
  const state = engine.getState();
  assert.equal(state.status, "ready");
  assert.equal(state.article?.blocks.length, 2);
  await engine.close();
});

test("a tree with no article container produces the error state", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();
  engine.handleTree({
    title: "Landing page",
    byline: "",
    tree: { tag: "body", text: "Buy now Sign up", linkText: "Buy now Sign up", children: [] },
  });
  const state = engine.getState();
  assert.equal(state.status, "error");
  assert.equal(state.error, "Couldn't find an article on this page.");
  assert.equal(fake.scripts.size, 0);
  await engine.close();
});

test("toggling again closes the session and removes script and overlay", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();
  const result = await engine.toggleForActiveTab();
  assert.equal(result, "closed");
  assert.equal(engine.getState().status, "idle");
  assert.equal(fake.scripts.size, 0);
  assert.equal(fake.slots.size, 0);
});

test("navigating the reading tab away closes the session; same-URL updates do not", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();
  engine.onTabUpdated({ id: "tab-1", url: "https://news.example.com/story/1", title: "Story (reloaded)", favicon: null });
  assert.equal(engine.isActive(), true, "reload update with same URL keeps the session");
  engine.onTabUpdated({ id: "tab-1", url: "https://news.example.com/story/2", title: "Next", favicon: null });
  assert.equal(engine.isActive(), false, "navigation to a new URL closes the session");
  assert.equal(fake.slots.size, 0);
});

test("switching to another tab closes the session", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();
  engine.onActiveTabChanged(fake.tabs[1]);
  assert.equal(engine.isActive(), false);
  assert.equal(fake.slots.size, 0);
  assert.equal(fake.scripts.size, 0);
});

test("closing the reading tab closes the session", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  await engine.toggleForActiveTab();
  engine.onTabClosed("tab-2");
  assert.equal(engine.isActive(), true);
  engine.onTabClosed("tab-1");
  assert.equal(engine.isActive(), false);
});

test("extraction timeout lands in the error state", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 20 });
  await engine.toggleForActiveTab();
  await new Promise((resolve) => setTimeout(resolve, 60));
  const state = engine.getState();
  assert.equal(state.status, "error");
  assert.equal(state.error, "Couldn't find an article on this page.");
  assert.equal(fake.scripts.size, 0);
  await engine.close();
});

test("toggle on a non-web tab is unavailable", async () => {
  const fake = fakeHost();
  fake.setActiveTab({ id: "tab-9", url: "about:blank", title: "Blank", favicon: null });
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  assert.equal(await engine.toggleForActiveTab(), "unavailable");
  assert.equal(engine.isActive(), false);
  assert.equal(fake.scripts.size, 0);
});

test("font size is kept in engine state across sessions", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { timeoutMs: 5000 });
  assert.equal(engine.getState().fontSize, "M");
  engine.setFontSize("L");
  await engine.toggleForActiveTab();
  assert.equal(engine.getState().fontSize, "L");
  await engine.close();
  assert.equal(engine.getState().fontSize, "L");
});
