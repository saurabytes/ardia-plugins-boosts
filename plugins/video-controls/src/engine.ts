// Video Controls engine: per-tab video session, controller script
// registration, state tracking across frames, command dispatch, remembered
// per-host speeds, and the runtime-registered dock. All host access goes
// through the Host interface so the engine is testable with a fake host
// (same pattern as the Boosts/Clipper/Reader plugins).

import {
  hostKey,
  hostOf,
  isWebUrl,
  nearestStep,
  patternForHost,
  pickBestState,
  rememberSpeed,
  rememberedFor,
  sanitizeCommand,
  sanitizeRemembered,
  sanitizeState,
  type RememberedSpeeds,
  type VideoCommand,
  type VideoState,
} from "./video.ts";
import { CONTROLLER_CODE, CONTROLLER_ID, PIP_HELPER_CODE, PIP_HELPER_ID, TOPIC_COMMAND } from "./controller.ts";

export interface TabLike {
  id: string;
  url: string;
  title: string;
  favicon?: string | null;
}

export interface ScriptRegistration {
  id: string;
  matches: string[];
  excludeMatches: string[];
  code: string;
  runAt: string;
  world: string;
  allFrames: boolean;
}

export interface Host {
  storageGet(key: string): Promise<unknown>;
  storageSet(key: string, value: unknown): Promise<void>;
  registerScript(script: ScriptRegistration): string;
  unregisterScript(id: string): boolean;
  activeTab(): TabLike | null;
  reloadTab(tabId: string): Promise<void>;
  broadcast(topic: string, payload: unknown): number;
  notify(title: string, body: string): Promise<void>;
  registerDock(options: { id: string; title: string; edge: string; view: string }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
}

export type SessionStatus = "no-tab" | "waiting" | "ready" | "no-video";

export interface EngineState {
  status: SessionStatus;
  tab: TabLike | null;
  host: string;
  video: VideoState | null;
  rememberSpeed: boolean;
  remembered: RememberedSpeeds;
  needsReload: boolean;
}

export interface EngineOptions {
  now?: () => number;
  staleMs?: number;
}

const SETTINGS_KEY = "video-controls.settings.v1";
const REMEMBERED_KEY = "video-controls.remembered.v1";
const DEFAULT_STALE_MS = 12000;

export function createEngine(host: Host, options: EngineOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;

  let panelHandle: number | null = null;
  let panelOpens = 0;
  let remember = true;
  let remembered: RememberedSpeeds = {};
  let sessionTabId = "";
  let sessionHost = "";
  let sessionPattern = "";
  let scriptRegistered = false;
  let everReported = false;
  let reports = new Map<string, VideoState>();
  let appliedFor = ""; // "tabId|frameId|host" we already auto-applied speed to
  let problems: string[] = [];

  // ---------- dock (runtime-registered, same as Boosts/Clipper) ----------

  async function openPanel(): Promise<boolean> {
    if (panelHandle !== null) return true;
    try {
      panelHandle = await host.registerDock({ id: "video-controls.dock", title: "Video Controls", edge: "right", view: "src/panel.tsx" });
      panelOpens += 1;
      return true;
    } catch {
      panelHandle = null;
      return false;
    }
  }

  async function closePanel(): Promise<boolean> {
    if (panelHandle === null) return true;
    const handle = panelHandle;
    panelHandle = null;
    try {
      return await host.unregisterMount(handle);
    } catch {
      return false;
    }
  }

  async function togglePanel(): Promise<boolean> {
    if (panelHandle !== null) {
      await closePanel();
      return false;
    }
    const opened = await openPanel();
    if (opened) syncToActiveTab();
    return opened;
  }

  function panelOpen(): boolean {
    return panelHandle !== null;
  }

  // ---------- settings & remembered speeds ----------

  async function loadSettings(): Promise<void> {
    try {
      const raw = await host.storageGet(SETTINGS_KEY);
      if (raw && typeof raw === "object") {
        remember = (raw as Record<string, unknown>).rememberSpeed !== false;
      }
    } catch {
      remember = true;
    }
    try {
      remembered = sanitizeRemembered(await host.storageGet(REMEMBERED_KEY));
    } catch {
      remembered = {};
    }
  }

  async function setRememberSpeed(on: boolean): Promise<void> {
    remember = on;
    try {
      await host.storageSet(SETTINGS_KEY, { rememberSpeed: on });
    } catch {
      // Best-effort persistence.
    }
  }

  async function persistRemembered(): Promise<void> {
    try {
      await host.storageSet(REMEMBERED_KEY, remembered);
    } catch {
      // Best-effort persistence.
    }
  }

  async function forgetHost(hostName: string): Promise<void> {
    const key = hostKey(hostName);
    if (!key || !(key in remembered)) return;
    const next = { ...remembered };
    delete next[key];
    remembered = next;
    await persistRemembered();
  }

  // ---------- session / scripts ----------

  function unregisterScripts(): void {
    if (!scriptRegistered) return;
    scriptRegistered = false;
    try {
      host.unregisterScript(CONTROLLER_ID);
    } catch {
      // Script may already be gone.
    }
    try {
      host.unregisterScript(PIP_HELPER_ID);
    } catch {
      // Script may already be gone.
    }
  }

  function registerScripts(pattern: string): void {
    host.registerScript({
      id: CONTROLLER_ID,
      matches: [pattern],
      excludeMatches: [],
      code: CONTROLLER_CODE,
      runAt: "document_idle",
      world: "ISOLATED",
      allFrames: true,
    });
    host.registerScript({
      id: PIP_HELPER_ID,
      matches: [pattern],
      excludeMatches: [],
      code: PIP_HELPER_CODE,
      runAt: "document_idle",
      world: "MAIN",
      allFrames: true,
    });
    scriptRegistered = true;
  }

  function clearSession(): void {
    reports = new Map();
    everReported = false;
    appliedFor = "";
  }

  // Point the session at the active tab: register the controller for its
  // host pattern, drop stale frame reports on tab/host change. Runtime
  // scripts only apply on navigation, so a freshly-registered host needs
  // one reload before state flows (surfaced as needsReload).
  function syncToActiveTab(): TabLike | null {
    const tab = host.activeTab();
    if (!tab || !isWebUrl(tab.url)) {
      if (sessionTabId) {
        sessionTabId = "";
        sessionHost = "";
        sessionPattern = "";
        clearSession();
        unregisterScripts();
      }
      return tab;
    }
    const tabHost = hostOf(tab.url);
    const pattern = patternForHost(tabHost);
    if (tab.id !== sessionTabId || pattern !== sessionPattern) {
      sessionTabId = tab.id;
      sessionHost = tabHost;
      sessionPattern = pattern;
      clearSession();
      unregisterScripts();
      if (pattern) registerScripts(pattern);
      requestState();
    }
    return tab;
  }

  function requestState(): void {
    try {
      host.broadcast(TOPIC_COMMAND, { type: "request-state" });
    } catch {
      // No controller listening yet (tab not reloaded since registration).
    }
  }

  async function reloadActiveTab(): Promise<void> {
    const tab = host.activeTab();
    if (!tab || !isWebUrl(tab.url)) throw new Error("Open a website first.");
    syncToActiveTab();
    await host.reloadTab(tab.id);
  }

  // ---------- state intake ----------

  function bestState(): VideoState | null {
    const cutoff = now() - staleMs;
    const fresh = [...reports.values()].filter((report) => report.at >= cutoff);
    return pickBestState(fresh);
  }

  function maybeApplyRemembered(state: VideoState): void {
    if (!remember || !state.hasVideo) return;
    const marker = `${sessionTabId}|${state.frameId}|${state.host}`;
    if (appliedFor === marker) return;
    const rate = rememberedFor(remembered, state.host || sessionHost);
    if (rate === null) {
      appliedFor = marker;
      return;
    }
    if (Math.abs(state.playbackRate - rate) <= 0.001) {
      appliedFor = marker;
      return;
    }
    appliedFor = marker;
    dispatch({ type: "set-speed", rate }, state.frameId);
  }

  function handleState(raw: unknown): VideoState {
    const state = sanitizeState(raw, now());
    if (state.frameId) reports.set(state.frameId, state);
    everReported = true;
    if (state.hasVideo) maybeApplyRemembered(state);
    return state;
  }

  function handleReady(): void {
    everReported = true;
    requestState();
  }

  // ---------- commands ----------

  function dispatch(command: VideoCommand, frameId?: string): void {
    const clean = sanitizeCommand(command);
    const target = frameId ?? bestState()?.frameId ?? "";
    host.broadcast(TOPIC_COMMAND, target ? { ...clean, frameId: target } : clean);
  }

  function sendCommand(command: VideoCommand): void {
    syncToActiveTab();
    dispatch(command);
    if (command.type === "set-speed" && remember) {
      const hostName = bestState()?.host || sessionHost;
      if (hostName) {
        remembered = rememberSpeed(remembered, hostName, nearestStep(command.rate));
        void persistRemembered();
      }
    }
    // speed-up/speed-down go through stepSpeed(), which remembers the
    // resulting step; a raw speed-up/speed-down dispatched here still works
    // in-page but is not remembered.
  }

  // Speed up/down with memory: compute the target step from the last known
  // rate, dispatch an explicit set-speed, and remember it.
  function stepSpeed(direction: 1 | -1): void {
    syncToActiveTab();
    const current = bestState();
    const from = current?.playbackRate ?? 1;
    const steps = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
    let target = nearestStep(from);
    if (direction > 0) {
      for (const step of steps) if (step > from + 0.001) { target = step; break; }
    } else {
      for (let i = steps.length - 1; i >= 0; i--) if (steps[i] < from - 0.001) { target = steps[i]; break; }
    }
    dispatch({ type: "set-speed", rate: target });
    if (remember) {
      const hostName = current?.host || sessionHost;
      if (hostName) {
        remembered = rememberSpeed(remembered, hostName, target);
        void persistRemembered();
      }
    }
  }

  // ---------- lifecycle ----------

  function getState(): EngineState {
    const tab = host.activeTab();
    const webTab = tab && isWebUrl(tab.url) ? tab : null;
    const video = bestState();
    let status: SessionStatus;
    if (!webTab) status = "no-tab";
    else if (video?.hasVideo) status = "ready";
    else if (everReported || video) status = "no-video";
    else status = "waiting";
    return {
      status,
      tab: webTab,
      host: webTab ? hostOf(webTab.url) : "",
      video: video?.hasVideo ? video : null,
      rememberSpeed: remember,
      remembered: { ...remembered },
      needsReload: status === "waiting" && scriptRegistered,
    };
  }

  async function init(): Promise<{ problems: string[] }> {
    problems = [];
    await loadSettings();
    syncToActiveTab();
    return { problems: [...problems] };
  }

  // Called by main.ts on tab switch/navigation and by the panel poll.
  function onTabChanged(): void {
    syncToActiveTab();
    requestState();
  }

  function poll(): void {
    syncToActiveTab();
    if (panelHandle !== null) requestState();
  }

  function dispose(): void {
    unregisterScripts();
    clearSession();
    sessionTabId = "";
    sessionHost = "";
    sessionPattern = "";
  }

  return {
    init,
    getState,
    handleState,
    handleReady,
    sendCommand,
    stepSpeed,
    requestState,
    reloadActiveTab,
    onTabChanged,
    poll,
    dispose,
    setRememberSpeed,
    forgetHost,
    openPanel,
    closePanel,
    togglePanel,
    panelOpen,
    panelOpens: () => panelOpens,
    problems: () => [...problems],
  };
}
