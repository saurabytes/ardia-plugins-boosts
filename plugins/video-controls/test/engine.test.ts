import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, type Host, type ScriptRegistration, type TabLike } from "../src/engine.ts";
import { CONTROLLER_ID, PIP_HELPER_ID, TOPIC_COMMAND } from "../src/controller.ts";

function fakeHost() {
  const storage = new Map<string, unknown>();
  const scripts = new Map<string, ScriptRegistration>();
  const broadcasts: { topic: string; payload: unknown }[] = [];
  const reloads: string[] = [];
  const docks = new Map<number, { id: string; title: string; edge: string; view: string }>();
  let nextHandle = 100;
  let clock = 1_000_000;
  const tabs: TabLike[] = [
    { id: "tab-1", url: "https://www.youtube.com/watch?v=abc", title: "A video", favicon: null },
    { id: "tab-2", url: "https://example.com/article", title: "Article", favicon: null },
    { id: "tab-3", url: "ardia://settings", title: "Settings", favicon: null },
  ];
  let activeIndex = 0;

  const host: Host = {
    storageGet: async (key) => storage.get(key) ?? null,
    storageSet: async (key, value) => {
      storage.set(key, value);
    },
    registerScript: (script) => {
      scripts.set(script.id, script);
      return script.id;
    },
    unregisterScript: (id) => scripts.delete(id),
    activeTab: () => tabs[activeIndex],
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

  return {
    host,
    storage,
    scripts,
    broadcasts,
    reloads,
    docks,
    tabs,
    setActive: (index: number) => {
      activeIndex = index;
    },
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
    commands: () => broadcasts.filter((entry) => entry.topic === TOPIC_COMMAND).map((entry) => entry.payload as Record<string, unknown>),
  };
}

function stateReport(overrides: Record<string, unknown> = {}) {
  return {
    frameId: "f-main",
    hasVideo: true,
    playing: true,
    currentTime: 30,
    duration: 600,
    playbackRate: 1,
    volume: 0.8,
    muted: false,
    loop: false,
    title: "A video",
    host: "www.youtube.com",
    url: "https://www.youtube.com/watch?v=abc",
    videoCount: 1,
    area: 640 * 360,
    ...overrides,
  };
}

test("init registers ISOLATED controller + MAIN PiP helper for the active host", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  const controller = fake.scripts.get(CONTROLLER_ID);
  const pip = fake.scripts.get(PIP_HELPER_ID);
  assert.ok(controller);
  assert.ok(pip);
  assert.equal(controller.world, "ISOLATED");
  assert.equal(controller.allFrames, true);
  assert.deepEqual(controller.matches, ["*://*.youtube.com/*"]);
  assert.equal(pip.world, "MAIN");
  assert.equal(engine.getState().status, "waiting");
  assert.equal(engine.getState().needsReload, true);
});

test("state report moves waiting -> ready and exposes the video", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport());
  const state = engine.getState();
  assert.equal(state.status, "ready");
  assert.equal(state.needsReload, false);
  assert.equal(state.video?.playing, true);
  assert.equal(state.video?.duration, 600);
  assert.equal(state.host, "www.youtube.com");
});

test("no-video report yields no-video status, not an error", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport({ hasVideo: false, videoCount: 0, area: 0 }));
  const state = engine.getState();
  assert.equal(state.status, "no-video");
  assert.equal(state.video, null);
});

test("non-web tab yields no-tab and unregisters scripts", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  assert.equal(fake.scripts.size, 2);
  fake.setActive(2); // ardia://settings
  engine.onTabChanged();
  assert.equal(engine.getState().status, "no-tab");
  assert.equal(fake.scripts.size, 0);
});

test("commands dispatch to the primary frame only", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport({ frameId: "f-embed", playing: false, area: 100 }));
  engine.handleState(stateReport({ frameId: "f-main", playing: true, area: 200 }));
  fake.broadcasts.length = 0;
  engine.sendCommand({ type: "toggle-play" });
  const sent = fake.commands();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "toggle-play");
  assert.equal(sent[0].frameId, "f-main"); // playing frame wins
});

test("seek and mute commands pass through sanitized", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport());
  fake.broadcasts.length = 0;
  engine.sendCommand({ type: "seek", delta: -10 });
  engine.sendCommand({ type: "toggle-mute" });
  engine.sendCommand({ type: "set-volume", volume: 5 });
  const sent = fake.commands();
  assert.deepEqual(sent[0], { type: "seek", delta: -10, frameId: "f-main" });
  assert.equal(sent[1].type, "toggle-mute");
  assert.equal(sent[2].volume, 1);
});

test("set-speed remembers per host; 1x clears the memory", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport());
  engine.sendCommand({ type: "set-speed", rate: 1.5 });
  assert.equal(engine.getState().remembered["youtube.com"], 1.5);
  engine.sendCommand({ type: "set-speed", rate: 1 });
  assert.equal(engine.getState().remembered["youtube.com"], undefined);
  // Persisted through storage.
  engine.sendCommand({ type: "set-speed", rate: 2 });
  await Promise.resolve();
  const stored = fake.storage.get("video-controls.remembered.v1") as Record<string, number>;
  assert.equal(stored["youtube.com"], 2);
});

test("remembered speed auto-applies once per frame", async () => {
  const fake = fakeHost();
  fake.storage.set("video-controls.remembered.v1", { "youtube.com": 1.75 });
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  fake.broadcasts.length = 0;
  engine.handleState(stateReport({ playbackRate: 1 }));
  let sent = fake.commands().filter((cmd) => cmd.type === "set-speed");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].rate, 1.75);
  assert.equal(sent[0].frameId, "f-main");
  // Same frame again: no re-apply.
  engine.handleState(stateReport({ playbackRate: 1.75 }));
  sent = fake.commands().filter((cmd) => cmd.type === "set-speed");
  assert.equal(sent.length, 1);
  // New frame (new video): applies again.
  engine.handleState(stateReport({ frameId: "f-next", playbackRate: 1 }));
  sent = fake.commands().filter((cmd) => cmd.type === "set-speed");
  assert.equal(sent.length, 2);
});

test("remember toggle off stops auto-apply and recording", async () => {
  const fake = fakeHost();
  fake.storage.set("video-controls.remembered.v1", { "youtube.com": 1.75 });
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  await engine.setRememberSpeed(false);
  fake.broadcasts.length = 0;
  engine.handleState(stateReport({ playbackRate: 1 }));
  assert.equal(fake.commands().filter((cmd) => cmd.type === "set-speed").length, 0);
  engine.sendCommand({ type: "set-speed", rate: 2.5 });
  assert.equal(engine.getState().remembered["youtube.com"], 1.75); // unchanged
});

test("stepSpeed walks the ladder from the reported rate and remembers", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport({ playbackRate: 1.25 }));
  fake.broadcasts.length = 0;
  engine.stepSpeed(1);
  assert.equal(fake.commands()[0].rate, 1.5);
  assert.equal(engine.getState().remembered["youtube.com"], 1.5);
  engine.handleState(stateReport({ playbackRate: 1.5 }));
  engine.stepSpeed(-1);
  assert.equal(fake.commands().at(-1)?.rate, 1.25);
});

test("tab switch re-registers for the new host and drops stale reports", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport());
  assert.equal(engine.getState().status, "ready");
  fake.setActive(1); // example.com
  engine.onTabChanged();
  const state = engine.getState();
  assert.equal(state.status, "waiting");
  assert.equal(state.video, null);
  assert.deepEqual(fake.scripts.get(CONTROLLER_ID)?.matches, ["*://*.example.com/*"]);
});

test("stale reports expire: ready falls back after the stale window", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now, staleMs: 12000 });
  await engine.init();
  engine.handleState(stateReport());
  assert.equal(engine.getState().status, "ready");
  fake.advance(13000);
  const state = engine.getState();
  assert.equal(state.video, null);
  assert.equal(state.status, "no-video"); // controller reported before, just stale
});

test("panel lifecycle: toggle opens/closes the runtime dock, panelOpens counts", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  assert.equal(engine.panelOpen(), false);
  assert.equal(await engine.togglePanel(), true);
  assert.equal(engine.panelOpen(), true);
  assert.equal(engine.panelOpens(), 1);
  assert.equal(fake.docks.size, 1);
  assert.equal(await engine.togglePanel(), false);
  assert.equal(engine.panelOpen(), false);
  assert.equal(fake.docks.size, 0);
  assert.equal(await engine.openPanel(), true);
  assert.equal(engine.panelOpens(), 2);
  assert.equal(await engine.openPanel(), true); // idempotent
  assert.equal(engine.panelOpens(), 2);
});

test("poll requests state only while the panel is open", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  fake.broadcasts.length = 0;
  engine.poll();
  assert.equal(fake.commands().length, 0);
  await engine.openPanel();
  engine.poll();
  assert.equal(fake.commands().filter((cmd) => cmd.type === "request-state").length, 1);
});

test("reloadActiveTab reloads the active web tab and rejects non-web tabs", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  await engine.reloadActiveTab();
  assert.deepEqual(fake.reloads, ["tab-1"]);
  fake.setActive(2);
  await assert.rejects(() => engine.reloadActiveTab(), /Open a website first/);
});

test("dispose unregisters scripts and clears the session", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport());
  engine.dispose();
  assert.equal(fake.scripts.size, 0);
  fake.setActive(1);
  engine.onTabChanged(); // re-registers cleanly after dispose
  assert.equal(fake.scripts.size, 2);
});

test("forgetHost removes a remembered speed and persists", async () => {
  const fake = fakeHost();
  const engine = createEngine(fake.host, { now: fake.now });
  await engine.init();
  engine.handleState(stateReport());
  engine.sendCommand({ type: "set-speed", rate: 2 });
  assert.equal(engine.getState().remembered["youtube.com"], 2);
  await engine.forgetHost("www.youtube.com");
  assert.equal(engine.getState().remembered["youtube.com"], undefined);
  const stored = fake.storage.get("video-controls.remembered.v1") as Record<string, number>;
  assert.deepEqual(stored, {});
});
