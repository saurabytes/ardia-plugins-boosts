// Boosts engine: file-backed boost storage, registration with Ardia's page
// script/style host, picker orchestration, and Arc import. All host access
// goes through the Host interface so the engine is testable with a fake host.

import {
  LIMITS,
  arcImportBoost,
  boostHosts,
  boostsForUrl,
  defaultBoost,
  exampleBoosts,
  generateCss,
  generateJs,
  hostOf,
  isWebUrl,
  makeBoostId,
  patternForHost,
  primaryBoostForUrl,
  resetBoostEdits,
  sanitizeBoost,
  serializeBoostJson,
  themeSpecFor,
  validSelector,
  type Boost,
  type Rule,
  type Zap,
} from "./boosts.ts";
import { PICKER_CODE, PICKER_ID, TOPIC_PICK_START } from "./picker.ts";

export const POPOUT_URL = "ardia://plugin/boosts/panel";
const BOOSTS_PAGE_PREFIX = "ardia://plugin/boosts/";

export interface SplitLike {
  id: string;
  windowId: string;
  tabs: string[];
}

export interface TabLike {
  id: string;
  windowId?: string;
  profile?: string;
  url: string;
  title: string;
  favicon?: string | null;
  active?: boolean;
  lastActiveAt?: number;
}

export interface StyleRegistration {
  id: string;
  matches: string[];
  excludeMatches: string[];
  css: string;
  allFrames: boolean;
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
  paths(): { storageDir: string; pluginDir: string; homeDir: string | null; configDir: string | null };
  readDir(path: string): Promise<{ name: string; kind: string }[]>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  watch(path: string, onChange: (path: string) => void): Promise<number>;
  unwatch(id: number): void;
  openPath(path: string): Promise<void>;
  registerStyle(style: StyleRegistration): string;
  updateStyle?(id: string, css: string): void;
  unregisterStyle(id: string): boolean;
  registerScript(script: ScriptRegistration): string;
  unregisterScript(id: string): boolean;
  listRegistrations(): { scripts: { id: string }[]; styles: { id: string }[] };
  applyForSite(site: string, spec: Record<string, unknown> | null): boolean;
  activeTab(): TabLike | null;
  listTabs(): TabLike[];
  reloadTab(tabId: string): Promise<void>;
  newTab?(options: { window?: string; profile?: string; url: string; background?: boolean }): Promise<{ tabId: string; windowId: string }>;
  listSplits?(windowId?: string): Promise<SplitLike[]>;
  createSplit?(tabs: string[], orientation?: "horizontal" | "vertical"): Promise<SplitLike>;
  resizeSplit?(splitId: string, sizes: number[]): Promise<void>;
  removeSplitTab?(tabId: string): Promise<void>;
  separateSplit?(splitId: string): Promise<void>;
  openWindow?(url: string): Promise<{ windowId?: string; tabId?: string; little?: boolean } | void>;
  closeWindow?(windowId: string, little?: boolean): Promise<void>;
  focusTab?(tabId: string): Promise<void>;
  closeTab?(tabId: string): Promise<void>;
  broadcast(topic: string, payload: unknown): number;
  notify(title: string, body: string): Promise<void>;
  registerDock(options: {
    id: string;
    title: string;
    edge: string;
    view: string;
    export?: string;
    props?: unknown;
  }): Promise<number>;
  registerSlot(options: {
    slot: string;
    key?: string;
    mode?: "prepend" | "append" | "wrap" | "replace";
    view: string;
    export?: string;
    props?: unknown;
  }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
}

export interface Settings {
  dir?: string;
  allOff?: boolean;
  watchMode?: boolean;
  seeded?: boolean;
  sidebarWidth?: number;
  sidebarSide?: "left" | "right";
  popGeom?: { x: number; y: number; w: number; h: number };
}

export interface LiveUpdate {
  boostId: string;
  boostName: string;
  kind: "css" | "js" | "both";
  files: ("boost.json" | "styles.css" | "script.js")[];
  at: number;
}

export interface ImportResult {
  imported: string[];
  skipped: string[];
  error?: string;
}

const SETTINGS_KEY = "boosts.settings.v1";

function styleId(boostId: string): string {
  return `boost-${boostId}-style`;
}

function scriptId(boostId: string): string {
  return `boost-${boostId}-script`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createEngine(host: Host) {
  let boosts: Boost[] = [];
  let settings: Settings = {};
  let dir = "";
  let problems: string[] = [];
  let watchId: number | null = null;
  const subWatches = new Map<string, number>();
  const watchedBoosts = new Map<string, string | null>();
  let lastUpdate: LiveUpdate | null = null;
  const MAX_SUB_WATCHES = 24;
  interface WindowPanel {
    mountId: number;
    windowId: string;
    pageKey: string;
    pageUrl: string;
    slotHandle: number;
    panelTabId: string;
    popWindowId?: string;
    popLittle?: boolean;
    targetTabId: string;
    splitId: string | null;
    side: "left" | "right";
    popped: boolean;
  }
  const windowPanels = new Map<string, WindowPanel>();
  const liveMounts = new Map<number, WindowPanel>();
  let nextMountId = 0;
  let panelOpens = 0;
  let panelOpQueue: Promise<unknown> = Promise.resolve();
  const lastWebTabByWindow = new Map<string, TabLike>();
  let lastWebTabGlobal: TabLike | null = null;

  function enqueuePanelOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = panelOpQueue.then(fn, fn);
    panelOpQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  const DEFAULT_WINDOW = "__default__";

  function isBoostsPageUrl(url: string | undefined): boolean {
    return typeof url === "string" && url.toLowerCase().startsWith(BOOSTS_PAGE_PREFIX);
  }

  function windowKeyOf(tab: TabLike | null | undefined): string {
    return tab?.windowId && tab.windowId.trim() ? tab.windowId : DEFAULT_WINDOW;
  }

  function rememberWebTab(tab: TabLike | null | undefined): void {
    if (tab && isWebUrl(tab.url)) {
      const copy = { ...tab };
      lastWebTabGlobal = copy;
      if (tab.windowId) lastWebTabByWindow.set(tab.windowId, copy);
    }
  }

  function resolveTargetTab(windowId?: string): TabLike | null {
    const direct = host.activeTab();
    if (direct && isWebUrl(direct.url)) {
      rememberWebTab(direct);
      if (!windowId || windowId === DEFAULT_WINDOW || direct.windowId === windowId) {
        return direct;
      }
    }
    const tabs = host.listTabs();
    const webTabs = tabs.filter((t) => isWebUrl(t.url));
    if (windowId && windowId !== DEFAULT_WINDOW) {
      const inWindow = webTabs.filter((t) => t.windowId === windowId);
      const tracked = windowPanels.get(windowId);
      if (tracked) {
        const paired = inWindow.find((t) => t.id === tracked.targetTabId);
        if (paired && paired.active) {
          rememberWebTab(paired);
          return paired;
        }
      }
      const activeInWindow = inWindow.find((t) => t.active);
      if (activeInWindow) {
        rememberWebTab(activeInWindow);
        return activeInWindow;
      }
      const remembered = lastWebTabByWindow.get(windowId);
      if (remembered) {
        const stillOpen = inWindow.find((t) => t.id === remembered.id);
        if (stillOpen) {
          rememberWebTab(stillOpen);
          return stillOpen;
        }
      }
      if (inWindow.length > 0) {
        inWindow.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
        rememberWebTab(inWindow[0]);
        return inWindow[0];
      }
    }
    if (lastWebTabGlobal) {
      const stillOpen = webTabs.find((t) => t.id === lastWebTabGlobal!.id);
      if (stillOpen) {
        rememberWebTab(stillOpen);
        return stillOpen;
      }
    }
    const activeWeb = webTabs.filter((t) => t.active);
    const pool = activeWeb.length > 0 ? activeWeb : webTabs;
    if (pool.length > 0) {
      pool.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
      rememberWebTab(pool[0]);
      return pool[0];
    }
    if (direct && !isBoostsPageUrl(direct.url)) return direct;
    return tabs.find((t) => t.active && !isBoostsPageUrl(t.url)) ?? tabs.find((t) => !isBoostsPageUrl(t.url)) ?? null;
  }

  function resolveWindowKey(windowId?: string): string {
    if (windowId && windowId.trim()) return windowId;
    const direct = host.activeTab();
    if (direct && isBoostsPageUrl(direct.url)) {
      for (const entry of windowPanels.values()) {
        if (entry.panelTabId === direct.id) return entry.windowId;
      }
    }
    return windowKeyOf(resolveTargetTab());
  }

  async function disposePanelEntry(entry: WindowPanel): Promise<boolean> {
    liveMounts.delete(entry.mountId);
    const current = windowPanels.get(entry.windowId);
    if (current && current.mountId === entry.mountId) {
      windowPanels.delete(entry.windowId);
    }
    watchedBoosts.delete(entry.windowId);
    void syncSubWatches();
    let ok = true;
    if (entry.popped && entry.popWindowId && host.closeWindow) {
      try {
        await host.closeWindow(entry.popWindowId, entry.popLittle);
      } catch {
        // Window may already be closed; fall through to tab close check.
      }
    }
    if (entry.panelTabId && host.closeTab) {
      const stillExists = host.listTabs().some((t) => t.id === entry.panelTabId);
      if (stillExists) {
        try {
          await host.closeTab(entry.panelTabId);
        } catch {
          ok = false;
        }
      }
    }
    try {
      await host.unregisterMount(entry.slotHandle);
    } catch {
      ok = false;
    }
    return ok;
  }

  async function pairSplitForTab(
    windowId: string,
    panelTabId: string,
    targetTabId: string,
    side: "left" | "right",
  ): Promise<string | null> {
    if (!host.createSplit) return null;
    const splits = host.listSplits ? await host.listSplits(windowId === DEFAULT_WINDOW ? undefined : windowId) : [];
    const existingPanelSplit = splits.find((s) => s.tabs.includes(panelTabId));
    if (existingPanelSplit && host.removeSplitTab) {
      try {
        await host.removeSplitTab(panelTabId);
      } catch {
        // Ignore if already removed.
      }
    }
    const freshSplits = host.listSplits ? await host.listSplits(windowId === DEFAULT_WINDOW ? undefined : windowId) : splits;
    const targetSplit = freshSplits.find((s) => s.tabs.includes(targetTabId));
    let paneTabs: string[];
    let sizes: number[];
    if (targetSplit) {
      const others = targetSplit.tabs.filter((id) => id !== panelTabId);
      if (others.length >= 3) {
        return null;
      }
      if (host.separateSplit) {
        await host.separateSplit(targetSplit.id);
      }
      paneTabs = side === "left" ? [panelTabId, ...others] : [...others, panelTabId];
      sizes = others.length === 2 ? (side === "left" ? [26, 37, 37] : [37, 37, 26]) : side === "left" ? [28, 72] : [72, 28];
    } else {
      paneTabs = side === "left" ? [panelTabId, targetTabId] : [targetTabId, panelTabId];
      sizes = side === "left" ? [28, 72] : [72, 28];
    }
    const created = await host.createSplit(paneTabs, "horizontal");
    if (host.resizeSplit) {
      try {
        await host.resizeSplit(created.id, sizes);
      } catch {
        // Resize is best-effort.
      }
    }
    return created.id;
  }

  // Per-window native split pane + standalone pop-out window (zero <NativeSlot />):
  // - Never uses content.root wrap / <NativeSlot />, avoiding Ardia's upstream
  //   GPUI retained-subtree splicing + Portal bug where hovering or setState
  //   hides/re-renders the webpage.
  // - Never uses global registerDock, so opening Boosts in one window leaves
  //   every other Ardia window completely untouched, and multiple windows can
  //   run independent Boosts panels simultaneously.
  async function openSplitPanelUnlocked(wKey: string, targetTab: TabLike, side: "left" | "right"): Promise<boolean> {
    const existing = windowPanels.get(wKey);
    const panelTabAlive = existing && host.listTabs().some((t) => t.id === existing.panelTabId);
    if (existing && panelTabAlive && !existing.popped && existing.targetTabId === targetTab.id && existing.side === side) {
      return true;
    }
    // Reuse existing split tab in this window when switching side or moving to another tab!
    if (existing && panelTabAlive && !existing.popped && host.createSplit) {
      try {
        const splitId = await pairSplitForTab(wKey, existing.panelTabId, targetTab.id, side);
        if (splitId) {
          existing.targetTabId = targetTab.id;
          existing.splitId = splitId;
          existing.side = side;
          return true;
        }
      } catch {
        // Fall through to fresh mount if moving failed.
      }
    }
    const hadExisting = Boolean(existing && panelTabAlive);
    if (existing) {
      await disposePanelEntry(existing);
    }
    if (!host.newTab || !host.createSplit) return false;
    const mountId = ++nextMountId;
    const pageKey = `boosts/panel-${mountId}`;
    const pageUrl = `ardia://plugin/${pageKey}`;
    let slotHandle: number;
    try {
      slotHandle = await host.registerSlot({
        slot: "page.root",
        key: pageKey,
        mode: "replace",
        view: "src/panel.tsx",
        export: "default",
        props: { mode: "split", windowId: wKey, mountId },
      });
    } catch {
      return false;
    }
    let panelTabId = "";
    try {
      const opened = await host.newTab({
        window: wKey === DEFAULT_WINDOW ? undefined : wKey,
        profile: targetTab.profile,
        url: pageUrl,
        background: true,
      });
      panelTabId = opened.tabId;
      const splitId = await pairSplitForTab(wKey, panelTabId, targetTab.id, side);
      if (!splitId) {
        // Active tab is already in a 3-pane split — fall back to a standalone window!
        if (host.closeTab) {
          try {
            await host.closeTab(panelTabId);
          } catch {
            // Ignore cleanup error.
          }
        }
        try {
          await host.unregisterMount(slotHandle);
        } catch {
          // Ignore cleanup error.
        }
        return openPopoutUnlocked(wKey, targetTab);
      }
      const mounted: WindowPanel = {
        mountId,
        windowId: wKey,
        pageKey,
        pageUrl,
        slotHandle,
        panelTabId,
        targetTabId: targetTab.id,
        splitId,
        side,
        popped: false,
      };
      windowPanels.set(wKey, mounted);
      liveMounts.set(mountId, mounted);
      if (!hadExisting) panelOpens += 1;
      return true;
    } catch {
      if (panelTabId && host.closeTab) {
        try {
          await host.closeTab(panelTabId);
        } catch {
          // Ignore cleanup error.
        }
      }
      try {
        await host.unregisterMount(slotHandle);
      } catch {
        // Ignore cleanup error.
      }
      return false;
    }
  }

  async function openPopoutUnlocked(wKey: string, targetTab: TabLike | null): Promise<boolean> {
    const existing = windowPanels.get(wKey);
    const panelTabAlive = existing && host.listTabs().some((t) => t.id === existing.panelTabId);
    if (existing && panelTabAlive && existing.popped) {
      if (host.focusTab) {
        try {
          await host.focusTab(existing.panelTabId);
        } catch {
          // Best-effort focus.
        }
      }
      return true;
    }
    if (existing) {
      await disposePanelEntry(existing);
    }
    if (!host.openWindow) return false;
    const mountId = ++nextMountId;
    const pageKey = `boosts/popout-${mountId}`;
    const pageUrl = `ardia://plugin/${pageKey}`;
    let slotHandle: number;
    try {
      slotHandle = await host.registerSlot({
        slot: "page.root",
        key: pageKey,
        mode: "replace",
        view: "src/panel.tsx",
        export: "default",
        props: { mode: "popout", windowId: wKey, mountId },
      });
    } catch {
      return false;
    }
    try {
      const opened = await host.openWindow(pageUrl);
      const popTab =
        (opened && typeof opened === "object" && opened.tabId
          ? { id: opened.tabId }
          : host.listTabs().find((t) => t.url.toLowerCase() === pageUrl.toLowerCase())) ?? null;
      const mounted: WindowPanel = {
        mountId,
        windowId: wKey,
        pageKey,
        pageUrl,
        slotHandle,
        panelTabId: popTab?.id ?? "",
        popWindowId: opened && typeof opened === "object" ? opened.windowId : undefined,
        popLittle: opened && typeof opened === "object" ? opened.little : undefined,
        targetTabId: targetTab?.id ?? "",
        splitId: null,
        side: sidebarSide(),
        popped: true,
      };
      windowPanels.set(wKey, mounted);
      liveMounts.set(mountId, mounted);
      return true;
    } catch {
      try {
        await host.unregisterMount(slotHandle);
      } catch {
        // Ignore cleanup error.
      }
      return false;
    }
  }

  function openPanel(windowId?: string, options?: { popped?: boolean }): Promise<boolean> {
    return enqueuePanelOp(async () => {
      const targetTab = resolveTargetTab(windowId);
      const wKey = windowId && windowId.trim() ? windowId : windowKeyOf(targetTab);
      if (options?.popped) return openPopoutUnlocked(wKey, targetTab);
      if (!targetTab) return false;
      return openSplitPanelUnlocked(wKey, targetTab, sidebarSide());
    });
  }

  async function closePanelUnlocked(windowId?: string, mountId?: number): Promise<boolean> {
    const wKey = resolveWindowKey(windowId);
    const toRemove = new Map<number, WindowPanel>();
    const byWindow = windowPanels.get(wKey);
    if (byWindow) toRemove.set(byWindow.mountId, byWindow);
    if (typeof mountId === "number") {
      const byMount = liveMounts.get(mountId);
      if (byMount) toRemove.set(byMount.mountId, byMount);
    }
    if (toRemove.size === 0) {
      // Fallback: if closing from static ardia://plugin/boosts/panel tab.
      const direct = host.activeTab();
      if (direct && isBoostsPageUrl(direct.url) && host.closeTab) {
        try {
          await host.closeTab(direct.id);
        } catch {
          return false;
        }
      }
      return true;
    }
    let ok = true;
    for (const entry of toRemove.values()) {
      const removed = await disposePanelEntry(entry);
      if (!removed) ok = false;
    }
    return ok;
  }

  function closePanel(windowId?: string, mountId?: number): Promise<boolean> {
    return enqueuePanelOp(() => closePanelUnlocked(windowId, mountId));
  }

  function togglePanel(windowId?: string): Promise<boolean> {
    return enqueuePanelOp(async () => {
      const wKey = resolveWindowKey(windowId);
      const existing = windowPanels.get(wKey);
      const tabs = host.listTabs();
      const alive = existing && (!existing.panelTabId || tabs.some((t) => t.id === existing.panelTabId));
      if (existing && alive) {
        if (existing.popped) {
          const targetTab = resolveTargetTab(wKey);
          if (targetTab) {
            await openSplitPanelUnlocked(wKey, targetTab, sidebarSide());
          } else {
            await disposePanelEntry(existing);
          }
          return false;
        }
        // If Boosts is parked in a split with a *different* tab in this window,
        // move Boosts next to the currently active tab instead of silently closing
        // the off-screen split!
        const direct = host.activeTab();
        const activeInWindow =
          direct && (wKey === DEFAULT_WINDOW || direct.windowId === wKey)
            ? direct
            : resolveTargetTab(wKey);
        if (
          activeInWindow &&
          isWebUrl(activeInWindow.url) &&
          activeInWindow.id !== existing.targetTabId &&
          activeInWindow.id !== existing.panelTabId
        ) {
          return openSplitPanelUnlocked(wKey, activeInWindow, sidebarSide());
        }
        await disposePanelEntry(existing);
        return false;
      }
      if (existing && !alive) {
        await disposePanelEntry(existing);
      }
      const targetTab = resolveTargetTab(windowId);
      if (!targetTab) return false;
      const targetKey = windowId && windowId.trim() ? windowId : windowKeyOf(targetTab);
      return openSplitPanelUnlocked(targetKey, targetTab, sidebarSide());
    });
  }

  function isPopped(windowId?: string): boolean {
    if (windowId) return windowPanels.get(windowId)?.popped === true;
    const activeKey = resolveWindowKey();
    if (windowPanels.has(activeKey)) return windowPanels.get(activeKey)?.popped === true;
    for (const entry of windowPanels.values()) {
      if (entry.popped) return true;
    }
    return false;
  }

  function isPanelOpen(windowId?: string): boolean {
    if (windowId) return windowPanels.has(windowId);
    const activeKey = resolveWindowKey();
    if (windowPanels.has(activeKey)) return true;
    return windowPanels.size > 0;
  }

  function popOut(windowId?: string): Promise<boolean> {
    return enqueuePanelOp(async () => {
      const targetTab = resolveTargetTab(windowId);
      const wKey = windowId && windowId.trim() ? windowId : windowKeyOf(targetTab);
      return openPopoutUnlocked(wKey, targetTab);
    });
  }

  function closePopped(windowId?: string, mountId?: number): Promise<boolean> {
    return closePanel(windowId, mountId);
  }

  function dockBack(windowId?: string): Promise<boolean> {
    return enqueuePanelOp(async () => {
      const targetTab = resolveTargetTab(windowId);
      if (!targetTab) return false;
      const wKey = windowId && windowId.trim() ? windowId : windowKeyOf(targetTab);
      return openSplitPanelUnlocked(wKey, targetTab, sidebarSide());
    });
  }

  function syncWindowPanels(options?: { checkClosed?: boolean }): Promise<void> {
    const direct = host.activeTab();
    if (direct && isWebUrl(direct.url)) rememberWebTab(direct);
    if (windowPanels.size === 0 && liveMounts.size === 0) return Promise.resolve();
    const checkClosed = options?.checkClosed ?? false;
    let missingTabId = false;
    for (const entry of windowPanels.values()) {
      if (!entry.panelTabId) {
        missingTabId = true;
        break;
      }
    }
    if (!checkClosed && !missingTabId && liveMounts.size === windowPanels.size) {
      return Promise.resolve();
    }
    const tabs = host.listTabs();
    let needsCleanup = false;
    for (const entry of windowPanels.values()) {
      if (!entry.panelTabId) {
        const found = tabs.find((t) => t.url.toLowerCase() === entry.pageUrl.toLowerCase());
        if (found) entry.panelTabId = found.id;
      } else if (!tabs.some((t) => t.id === entry.panelTabId)) {
        needsCleanup = true;
      }
    }
    if (!needsCleanup && liveMounts.size === windowPanels.size) return Promise.resolve();
    return enqueuePanelOp(async () => {
      const freshTabs = host.listTabs();
      for (const entry of [...windowPanels.values()]) {
        if (entry.panelTabId && !freshTabs.some((t) => t.id === entry.panelTabId)) {
          await disposePanelEntry(entry);
        }
      }
      const activeIds = new Set([...windowPanels.values()].map((e) => e.mountId));
      for (const entry of [...liveMounts.values()]) {
        if (!activeIds.has(entry.mountId)) {
          await disposePanelEntry(entry);
        }
      }
    });
  }
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingWatchBoostId: string | null = null;
  let writing = false;
  const diskSnapshot = new Map<string, { json: string; css: string; js: string }>();
  const appliedSignatures = new Map<string, string>();
  const appliedChromeSites = new Set<string>();
  const registeredStyleMatches = new Map<string, string>();
  const appliedCss = new Map<string, string>();
  const appliedJs = new Map<string, string>();

  function defaultDir(): string {
    const paths = host.paths();
    const base = paths.configDir ?? paths.storageDir;
    return `${base.replace(/\/$/, "")}/boosts`;
  }

  function boostDir(boostId: string): string {
    return `${dir}/${boostId}`;
  }

  async function readOptional(path: string): Promise<string> {
    try {
      return await host.readText(path);
    } catch {
      return "";
    }
  }

  async function loadAll(): Promise<void> {
    problems = [];
    const next: Boost[] = [];
    let entries: { name: string; kind: string }[] = [];
    try {
      entries = await host.readDir(dir);
    } catch (error) {
      problems.push(`Could not read boosts folder: ${errorText(error)}`);
    }
    const folders = entries
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
    for (const folder of folders) {
      const jsonText = await readOptional(`${dir}/${folder}/boost.json`);
      if (!jsonText) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText);
      } catch {
        problems.push(`${folder}: boost.json is not valid JSON — skipped.`);
        continue;
      }
      const css = await readOptional(`${dir}/${folder}/styles.css`);
      const js = await readOptional(`${dir}/${folder}/script.js`);
      const boost = sanitizeBoost(parsed, css, js, folder);
      if (!boost) {
        problems.push(`${folder}: no valid site pattern in boost.json — skipped.`);
        continue;
      }
      diskSnapshot.set(folder, { json: jsonText, css, js });
      next.push(boost);
      if (next.length >= LIMITS.MAX_BOOSTS) {
        problems.push(`Boost limit reached (${LIMITS.MAX_BOOSTS}); extra folders were skipped.`);
        break;
      }
    }
    next.sort((a, b) => a.name.localeCompare(b.name));
    boosts = next;
  }

  function signatureFor(boost: Boost): string {
    const active = boost.enabled && !settings.allOff;
    return JSON.stringify({
      active,
      matches: boost.matches,
      css: active ? generateCss(boost) : "",
      js: active ? generateJs(boost) : "",
      runAt: boost.runAt,
      world: boost.world,
      theme: themeSpecFor(boost),
    });
  }

  function fallbackSiteThemeSpec(excludeBoostId: string, site: string): Record<string, unknown> | null {
    if (settings.allOff) return null;
    for (const other of boosts) {
      if (other.id === excludeBoostId || !other.enabled || !other.tintChrome || !other.tint) continue;
      if (!boostHosts(other).includes(site)) continue;
      const spec = themeSpecFor(other);
      if (spec) return spec;
    }
    return null;
  }

  type PickAppliedEvent = { mode: "zap" | "style" | "copy"; boostId: string };
  type TabChangeEvent = { kind: "active" | "updated"; tab?: { id?: string; windowId?: string } | null };
  const pickAppliedListeners = new Set<(event: PickAppliedEvent) => void>();
  const pickDoneListeners = new Set<() => void>();
  const boostsChangedListeners = new Set<() => void>();
  const tabEventListeners = new Set<(event: TabChangeEvent) => void>();

  function onPickApplied(listener: (event: PickAppliedEvent) => void): () => void {
    pickAppliedListeners.add(listener);
    return () => {
      pickAppliedListeners.delete(listener);
    };
  }

  function notifyPickApplied(event: PickAppliedEvent): void {
    for (const listener of [...pickAppliedListeners]) {
      try {
        listener(event);
      } catch {
        // Listener failure should not break picker flow.
      }
    }
  }

  function onPickDone(listener: () => void): () => void {
    pickDoneListeners.add(listener);
    return () => {
      pickDoneListeners.delete(listener);
    };
  }

  function notifyPickDone(): void {
    for (const listener of [...pickDoneListeners]) {
      try {
        listener();
      } catch {
        // Listener failure should not break picker flow.
      }
    }
  }

  function onBoostsChanged(listener: () => void): () => void {
    boostsChangedListeners.add(listener);
    return () => {
      boostsChangedListeners.delete(listener);
    };
  }

  function notifyBoostsChanged(): void {
    for (const listener of [...boostsChangedListeners]) {
      try {
        listener();
      } catch {
        // Listener failure should not break engine updates.
      }
    }
  }

  function onTabEvent(listener: (event: TabChangeEvent) => void): () => void {
    tabEventListeners.add(listener);
    return () => {
      tabEventListeners.delete(listener);
    };
  }

  function notifyTabEvent(event: TabChangeEvent): void {
    for (const listener of [...tabEventListeners]) {
      try {
        listener(event);
      } catch {
        // Listener failure should not break tab updates.
      }
    }
  }

  function applyBoost(
    boost: Boost,
    source: "internal" | "external" = "internal",
    changedFiles?: ("boost.json" | "styles.css" | "script.js")[],
  ): string[] {
    const errors: string[] = [];
    const signature = signatureFor(boost);
    if (appliedSignatures.get(boost.id) === signature) return errors;
    const active = boost.enabled && !settings.allOff;
    const nextCss = active ? generateCss(boost) : "";
    const nextJs = active ? generateJs(boost) : "";
    const prevCss = appliedCss.get(boost.id) ?? "";
    const prevJs = appliedJs.get(boost.id) ?? "";
    const matchesKey = JSON.stringify(boost.matches);
    try {
      if (active) {
        if (nextCss) {
          const id = styleId(boost.id);
          if (host.updateStyle && registeredStyleMatches.get(boost.id) === matchesKey) {
            try {
              host.updateStyle(id, nextCss);
            } catch {
              host.registerStyle({
                id,
                matches: boost.matches,
                excludeMatches: [],
                css: nextCss,
                allFrames: false,
              });
            }
          } else {
            host.registerStyle({
              id,
              matches: boost.matches,
              excludeMatches: [],
              css: nextCss,
              allFrames: false,
            });
            registeredStyleMatches.set(boost.id, matchesKey);
          }
        } else {
          host.unregisterStyle(styleId(boost.id));
          registeredStyleMatches.delete(boost.id);
        }
        if (nextJs) {
          host.registerScript({
            id: scriptId(boost.id),
            matches: boost.matches,
            excludeMatches: [],
            code: nextJs,
            runAt: boost.runAt,
            world: boost.world,
            allFrames: false,
          });
        } else {
          host.unregisterScript(scriptId(boost.id));
        }
      } else {
        host.unregisterStyle(styleId(boost.id));
        registeredStyleMatches.delete(boost.id);
        host.unregisterScript(scriptId(boost.id));
      }
    } catch (error) {
      errors.push(`${boost.name}: ${errorText(error)}`);
    }
    const scriptErrorsStart = errors.length;
    const spec = active ? themeSpecFor(boost) : null;
    for (const site of boostHosts(boost)) {
      const nextSpec = spec ?? fallbackSiteThemeSpec(boost.id, site);
      if (nextSpec === null && !appliedChromeSites.has(site)) continue;
      try {
        host.applyForSite(site, nextSpec);
        if (nextSpec) appliedChromeSites.add(site);
        else appliedChromeSites.delete(site);
      } catch (error) {
        errors.push(`${boost.name} chrome tint: ${errorText(error)}`);
        break;
      }
    }
    // Always record signature when style/script injection succeeded so a
    // best-effort chrome tint error can never trigger repeated re-application.
    if (scriptErrorsStart === 0) {
      appliedSignatures.set(boost.id, signature);
      appliedCss.set(boost.id, nextCss);
      appliedJs.set(boost.id, nextJs);
      if (source === "external") {
        const cssChanged = prevCss !== nextCss;
        const jsChanged = prevJs !== nextJs;
        if (cssChanged || jsChanged) {
          const files =
            changedFiles && changedFiles.length > 0
              ? changedFiles
              : cssChanged && jsChanged
                ? (["styles.css", "script.js"] as ("boost.json" | "styles.css" | "script.js")[])
                : jsChanged
                  ? (["script.js"] as ("boost.json" | "styles.css" | "script.js")[])
                  : (["styles.css"] as ("boost.json" | "styles.css" | "script.js")[]);
          lastUpdate = {
            boostId: boost.id,
            boostName: boost.name,
            kind: cssChanged && jsChanged ? "both" : jsChanged ? "js" : "css",
            files,
            at: Date.now(),
          };
        }
      }
    }
    return errors;
  }

  function applyAll(source: "internal" | "external" = "internal"): string[] {
    const errors: string[] = [];
    const live = new Set<string>();
    for (const boost of boosts) {
      live.add(styleId(boost.id));
      live.add(scriptId(boost.id));
      errors.push(...applyBoost(boost, source));
    }
    try {
      const registrations = host.listRegistrations();
      for (const style of registrations.styles) {
        if (style.id.startsWith("boost-") && style.id.endsWith("-style") && !live.has(style.id)) {
          host.unregisterStyle(style.id);
        }
      }
      for (const script of registrations.scripts) {
        if (script.id.startsWith("boost-") && script.id.endsWith("-script") && !live.has(script.id)) {
          host.unregisterScript(script.id);
        }
      }
    } catch {
      // Cleanup is best-effort; registrations are replaced on the next apply.
    }
    return errors;
  }

  async function saveBoost(boost: Boost): Promise<void> {
    const folder = boostDir(boost.id);
    await host.mkdir(folder);
    const json = serializeBoostJson(boost);
    const previous = diskSnapshot.get(boost.id);
    writing = true;
    try {
      if (!previous || previous.json !== json) await host.writeText(`${folder}/boost.json`, json);
      if (!previous || previous.css !== boost.css) await host.writeText(`${folder}/styles.css`, boost.css);
      if (!previous || previous.js !== boost.js) await host.writeText(`${folder}/script.js`, boost.js);
    } finally {
      writing = false;
    }
    diskSnapshot.set(boost.id, { json, css: boost.css, js: boost.js });
  }

  // Live watch is opt-in (off by default) so normal browsing incurs zero
  // filesystem watcher overhead or spurious FSEvents from .git / .DS_Store.
  function isWatchMode(): boolean {
    return settings.watchMode === true;
  }

  function isRelevantBoostFile(changedPath: string, isSubWatch: boolean): boolean {
    if (!changedPath) return true;
    const norm = changedPath.replace(/\\/g, "/");
    if (norm.includes("/.git/") || norm.endsWith("/.git")) return false;
    const base = norm.slice(norm.lastIndexOf("/") + 1);
    if (!base) return true;
    if (base.startsWith(".") || base.endsWith("~") || base.endsWith(".tmp") || base.endsWith(".swp")) {
      return false;
    }
    if (isSubWatch) {
      // Directory-level events may report the folder name itself; file events
      // must match one of the three boost files.
      if (base === "boost.json" || base === "styles.css" || base === "script.js") return true;
      return !base.includes(".");
    }
    return true;
  }

  function stopSubWatches(): void {
    for (const handle of subWatches.values()) {
      try {
        host.unwatch(handle);
      } catch {
        // Best-effort cleanup.
      }
    }
    subWatches.clear();
  }

  async function syncSubWatches(): Promise<void> {
    if (!isWatchMode()) {
      stopSubWatches();
      return;
    }
    const currentDir = dir;
    const ordered: string[] = [];
    for (const id of watchedBoosts.values()) {
      if (id && boosts.some((b) => b.id === id) && !ordered.includes(id)) {
        ordered.push(id);
      }
    }
    for (const boost of boosts) {
      if (boost.enabled && !ordered.includes(boost.id)) ordered.push(boost.id);
    }
    for (const boost of boosts) {
      if (!ordered.includes(boost.id)) ordered.push(boost.id);
    }
    const wanted = new Set(ordered.slice(0, MAX_SUB_WATCHES));
    for (const [id, handle] of [...subWatches.entries()]) {
      if (!wanted.has(id)) {
        subWatches.delete(id);
        try {
          host.unwatch(handle);
        } catch {
          // Ignore stale handles.
        }
      }
    }
    for (const id of wanted) {
      if (subWatches.has(id)) continue;
      try {
        const handle = await host.watch(boostDir(id), (changedPath) => {
          if (isRelevantBoostFile(changedPath, true)) scheduleReload(id);
        });
        if (dir !== currentDir || !isWatchMode() || subWatches.has(id)) {
          try {
            host.unwatch(handle);
          } catch {
            // Ignore cleanup errors.
          }
          continue;
        }
        subWatches.set(id, handle);
      } catch {
        // Subfolder may not exist yet or watch limit reached; root watch still covers it.
      }
    }
  }

  function scheduleReload(hintBoostId?: string): void {
    if (writing || !isWatchMode()) return;
    if (hintBoostId && pendingWatchBoostId === null) pendingWatchBoostId = hintBoostId;
    else if (!hintBoostId || pendingWatchBoostId !== hintBoostId) pendingWatchBoostId = "";
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      const target = pendingWatchBoostId;
      pendingWatchBoostId = null;
      reloadTimer = null;
      if (target) void syncBoostFiles(target);
      else void refresh();
    }, 250);
  }

  async function startWatching(): Promise<void> {
    if (watchId !== null) {
      try {
        host.unwatch(watchId);
      } catch {
        // Ignore stale watch handles.
      }
      watchId = null;
    }
    stopSubWatches();
    if (!isWatchMode()) return;
    try {
      watchId = await host.watch(dir, (changedPath) => {
        if (isRelevantBoostFile(changedPath, false)) scheduleReload();
      });
    } catch {
      watchId = null;
    }
    await syncSubWatches();
  }

  async function syncBoostFiles(
    boostId: string,
  ): Promise<{ boost: Boost; changed: boolean; cssChanged: boolean; jsChanged: boolean } | null> {
    const existing = get(boostId);
    if (!existing) {
      await refresh();
      const found = get(boostId);
      return found ? { boost: found, changed: true, cssChanged: true, jsChanged: false } : null;
    }
    const folder = boostDir(boostId);
    const [jsonText, css, js] = await Promise.all([
      readOptional(`${folder}/boost.json`),
      readOptional(`${folder}/styles.css`),
      readOptional(`${folder}/script.js`),
    ]);
    if (!jsonText) {
      await refresh();
      return null;
    }
    const previous = diskSnapshot.get(boostId);
    if (previous && previous.json === jsonText && previous.css === css && previous.js === js) {
      return { boost: existing, changed: false, cssChanged: false, jsChanged: false };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return { boost: existing, changed: false, cssChanged: false, jsChanged: false };
    }
    const updated = sanitizeBoost(parsed, css, js, boostId);
    if (!updated) return { boost: existing, changed: false, cssChanged: false, jsChanged: false };
    const changedFiles: ("boost.json" | "styles.css" | "script.js")[] = [];
    if (!previous || previous.json !== jsonText) changedFiles.push("boost.json");
    if (!previous || previous.css !== css) changedFiles.push("styles.css");
    if (!previous || previous.js !== js) changedFiles.push("script.js");
    const prevCss = appliedCss.get(boostId) ?? "";
    const prevJs = appliedJs.get(boostId) ?? "";
    diskSnapshot.set(boostId, { json: jsonText, css, js });
    const index = boosts.findIndex((entry) => entry.id === boostId);
    if (index >= 0) boosts[index] = updated;
    else boosts.push(updated);
    boosts.sort((a, b) => a.name.localeCompare(b.name));
    applyBoost(updated, "external", changedFiles);
    notifyBoostsChanged();
    const active = updated.enabled && !settings.allOff;
    const nextCss = active ? generateCss(updated) : "";
    const nextJs = active ? generateJs(updated) : "";
    return {
      boost: updated,
      changed: true,
      cssChanged: prevCss !== nextCss,
      jsChanged: prevJs !== nextJs,
    };
  }

  async function init(): Promise<{ boosts: Boost[]; problems: string[] }> {
    const stored = await host.storageGet(SETTINGS_KEY);
    settings = stored && typeof stored === "object" ? (stored as Settings) : {};
    dir = settings.dir && settings.dir.trim() ? settings.dir.trim().replace(/\/$/, "") : defaultDir();
    await host.mkdir(dir);
    await loadAll();
    if (boosts.length === 0 && !settings.seeded) {
      for (const example of exampleBoosts(Date.now())) {
        await saveBoost(example);
      }
      settings = { ...settings, seeded: true };
      await host.storageSet(SETTINGS_KEY, settings);
      await loadAll();
    } else if (!settings.seeded && boosts.length > 0) {
      settings = { ...settings, seeded: true };
      await host.storageSet(SETTINGS_KEY, settings);
    }
    applyAll();
    await startWatching();
    return { boosts: list(), problems: [...problems] };
  }

  async function refresh(): Promise<Boost[]> {
    const before = JSON.stringify(boosts);
    await loadAll();
    applyAll("external");
    await syncSubWatches();
    if (JSON.stringify(boosts) !== before) notifyBoostsChanged();
    return list();
  }

  function list(): Boost[] {
    return boosts.map((boost) => ({ ...boost }));
  }

  function get(boostId: string): Boost | null {
    return boosts.find((boost) => boost.id === boostId) ?? null;
  }

  async function upsert(boost: Boost): Promise<{ boost: Boost; errors: string[] }> {
    const clean = sanitizeBoost(boost, boost.css, boost.js, boost.id);
    if (!clean) throw new Error("Boost has no valid site pattern.");
    clean.updatedAt = Date.now();
    await saveBoost(clean);
    const index = boosts.findIndex((entry) => entry.id === clean.id);
    if (index >= 0) boosts[index] = clean;
    else boosts.push(clean);
    boosts.sort((a, b) => a.name.localeCompare(b.name));
    const errors = applyBoost(clean);
    void syncSubWatches();
    notifyBoostsChanged();
    return { boost: clean, errors };
  }

  async function remove(boostId: string): Promise<void> {
    const boost = get(boostId);
    host.unregisterStyle(styleId(boostId));
    registeredStyleMatches.delete(boostId);
    host.unregisterScript(scriptId(boostId));
    if (boost) {
      for (const site of boostHosts(boost)) {
        const nextSpec = fallbackSiteThemeSpec(boostId, site);
        if (nextSpec === null && !appliedChromeSites.has(site)) continue;
        try {
          host.applyForSite(site, nextSpec);
          if (nextSpec) appliedChromeSites.add(site);
          else appliedChromeSites.delete(site);
        } catch {
          // Tint cleanup is best-effort.
        }
      }
    }
    appliedSignatures.delete(boostId);
    appliedCss.delete(boostId);
    appliedJs.delete(boostId);
    diskSnapshot.delete(boostId);
    boosts = boosts.filter((entry) => entry.id !== boostId);
    void syncSubWatches();
    await host.remove(boostDir(boostId));
    notifyBoostsChanged();
  }

  async function duplicate(boostId: string): Promise<Boost> {
    const source = get(boostId);
    if (!source) throw new Error("Boost not found.");
    const taken = new Set(boosts.map((entry) => entry.id));
    const copy: Boost = {
      ...source,
      id: makeBoostId(source.name, taken, Math.random().toString(36).slice(2, 6)),
      name: `${source.name} copy`.slice(0, LIMITS.MAX_NAME_CHARS),
      zaps: source.zaps.map((zap) => ({ ...zap })),
      rules: source.rules.map((rule) => ({ ...rule, candidates: [...rule.candidates], declarations: [...rule.declarations] })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const result = await upsert(copy);
    return result.boost;
  }

  async function resetEdits(boostId: string): Promise<Boost> {
    const source = get(boostId);
    if (!source) throw new Error("Boost not found.");
    const result = await upsert(resetBoostEdits(source));
    return result.boost;
  }

  async function newBoostForUrl(url: string): Promise<Boost> {
    const hostName = hostOf(url);
    if (!hostName) throw new Error("Open a website first, then create a Boost for it.");
    const taken = new Set(boosts.map((entry) => entry.id));
    const boost = defaultBoost({
      id: makeBoostId(hostName, taken, Math.random().toString(36).slice(2, 6)),
      name: hostName,
      matches: [patternForHost(hostName, true)],
    });
    const result = await upsert(boost);
    return result.boost;
  }

  async function toggleForUrl(url: string): Promise<Boost> {
    const primary = primaryBoostForUrl(boosts, url);
    if (!primary) return newBoostForUrl(url);
    const result = await upsert({ ...primary, enabled: !primary.enabled });
    return result.boost;
  }

  async function setAllOff(allOff: boolean): Promise<void> {
    settings = { ...settings, allOff };
    await host.storageSet(SETTINGS_KEY, settings);
    applyAll();
    notifyBoostsChanged();
  }

  function sidebarWidth(): number {
    const raw = settings.sidebarWidth;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return 340;
    return Math.min(640, Math.max(280, Math.round(raw)));
  }

  async function setSidebarWidth(width: number): Promise<void> {
    const clean = Math.min(640, Math.max(280, Math.round(Number.isFinite(width) ? width : 340)));
    settings = { ...settings, sidebarWidth: clean };
    await host.storageSet(SETTINGS_KEY, settings);
  }

  function sidebarSide(): "left" | "right" {
    return settings.sidebarSide === "left" ? "left" : "right";
  }

  async function setSidebarSide(side: "left" | "right", windowId?: string): Promise<void> {
    const clean = side === "left" ? "left" : "right";
    settings = { ...settings, sidebarSide: clean };
    await host.storageSet(SETTINGS_KEY, settings);
    const wKey = windowId && windowId.trim() ? windowId : resolveWindowKey();
    const existing = windowPanels.get(wKey);
    if (existing && !existing.popped && existing.side !== clean) {
      const targetTab = host.listTabs().find((t) => t.id === existing.targetTabId) ?? resolveTargetTab(wKey);
      if (targetTab) {
        await enqueuePanelOp(() => openSplitPanelUnlocked(wKey, targetTab, clean));
      }
    }
  }

  async function setPopGeom(popGeom: { x: number; y: number; w: number; h: number }): Promise<void> {
    const clean = {
      x: Math.min(2400, Math.max(0, Math.round(Number.isFinite(popGeom.x) ? popGeom.x : 12))),
      y: Math.min(1400, Math.max(0, Math.round(Number.isFinite(popGeom.y) ? popGeom.y : 12))),
      w: Math.min(720, Math.max(300, Math.round(Number.isFinite(popGeom.w) ? popGeom.w : 384))),
      h: Math.min(1000, Math.max(320, Math.round(Number.isFinite(popGeom.h) ? popGeom.h : 600))),
    };
    settings = { ...settings, popGeom: clean };
    await host.storageSet(SETTINGS_KEY, settings);
  }

  async function setWatchMode(watchMode: boolean): Promise<void> {
    settings = { ...settings, watchMode };
    await host.storageSet(SETTINGS_KEY, settings);
    if (watchMode) await startWatching();
    else {
      if (watchId !== null) {
        try {
          host.unwatch(watchId);
        } catch {
          // Ignore stale watch handles.
        }
        watchId = null;
      }
      stopSubWatches();
    }
  }

  function setWatchedBoost(boostId: string | null, windowId?: string): void {
    const key = windowId && windowId.trim() ? windowId : DEFAULT_WINDOW;
    if (watchedBoosts.get(key) === boostId) return;
    if (boostId) watchedBoosts.set(key, boostId);
    else watchedBoosts.delete(key);
    void syncSubWatches();
  }

  async function setDir(nextDir: string): Promise<void> {
    const clean = nextDir.trim().replace(/\/$/, "");
    if (!clean) throw new Error("Folder path is empty.");
    await host.mkdir(clean);
    await host.readDir(clean);
    settings = { ...settings, dir: clean };
    await host.storageSet(SETTINGS_KEY, settings);
    dir = clean;
    diskSnapshot.clear();
    appliedSignatures.clear();
    appliedChromeSites.clear();
    registeredStyleMatches.clear();
    appliedCss.clear();
    appliedJs.clear();
    await loadAll();
    applyAll();
    await startWatching();
    notifyBoostsChanged();
  }

  async function resetDir(): Promise<void> {
    settings = { ...settings, dir: undefined };
    await host.storageSet(SETTINGS_KEY, settings);
    dir = defaultDir();
    await host.mkdir(dir);
    diskSnapshot.clear();
    appliedSignatures.clear();
    appliedChromeSites.clear();
    registeredStyleMatches.clear();
    appliedCss.clear();
    appliedJs.clear();
    await loadAll();
    applyAll();
    await startWatching();
    notifyBoostsChanged();
  }

  async function addZap(boostId: string, zap: Zap): Promise<Boost> {
    const boost = get(boostId);
    if (!boost) throw new Error("Boost not found.");
    if (!validSelector(zap.selector)) throw new Error("That element cannot be zapped.");
    const exists = boost.zaps.some(
      (entry) => entry.selector === zap.selector && entry.relatedSelector === zap.relatedSelector,
    );
    if (exists) return boost;
    const result = await upsert({ ...boost, zaps: [...boost.zaps, zap].slice(0, LIMITS.MAX_ZAPS) });
    return result.boost;
  }

  async function addRule(boostId: string, rule: Rule): Promise<{ boost: Boost; index: number }> {
    const boost = get(boostId);
    if (!boost) throw new Error("Boost not found.");
    const existing = boost.rules.findIndex((entry) => entry.selector === rule.selector);
    if (existing >= 0) return { boost, index: existing };
    const result = await upsert({ ...boost, rules: [...boost.rules, rule].slice(0, LIMITS.MAX_RULES) });
    return { boost: result.boost, index: result.boost.rules.length - 1 };
  }

  // The pending pick lives in the engine so picks started from the panel
  // and picks started from commands take the same path. (Previously only
  // the command path armed the handler, so panel picks were dropped.)
  let pick: { boostId: string; mode: "zap" | "style" | "copy"; at: number } | null = null;
  let pickerRegistered = false;
  let pickExpireTimer: ReturnType<typeof setTimeout> | null = null;

  function pendingPick(): { boostId: string; mode: "zap" | "style" | "copy"; at: number } | null {
    if (pick && Date.now() - pick.at > 180000) {
      stopPick();
    }
    return pick;
  }

  function clearPick(): void {
    pick = null;
  }

  async function startPick(
    boostId: string,
    mode: "zap" | "style" | "copy",
    windowId?: string,
  ): Promise<{ tabId: string; host: string }> {
    const boost = get(boostId);
    if (!boost) throw new Error("Boost not found.");
    const tab = resolveTargetTab(windowId);
    if (!tab || !isWebUrl(tab.url)) throw new Error("Open the website in the active tab first.");
    pick = { boostId, mode, at: Date.now() };
    const matches = boost.matches.length > 0 ? [...boost.matches] : [patternForHost(hostOf(tab.url), true)];
    host.registerScript({
      id: PICKER_ID,
      matches,
      excludeMatches: [],
      code: PICKER_CODE,
      runAt: "document_idle",
      world: "ISOLATED",
      allFrames: false,
    });
    pickerRegistered = true;
    if (pickExpireTimer) clearTimeout(pickExpireTimer);
    pickExpireTimer = setTimeout(() => {
      pickExpireTimer = null;
      if (pick && Date.now() - pick.at >= 180000) stopPick();
    }, 180000);
    host.broadcast(TOPIC_PICK_START, { mode });
    try {
      await host.reloadTab(tab.id);
    } catch (error) {
      stopPick();
      throw error;
    }
    return { tabId: tab.id, host: hostOf(tab.url) };
  }

  function stopPick(): void {
    pick = null;
    if (pickExpireTimer) {
      clearTimeout(pickExpireTimer);
      pickExpireTimer = null;
    }
    if (!pickerRegistered) return;
    pickerRegistered = false;
    try {
      host.unregisterScript(PICKER_ID);
    } catch {
      // Picker may already be gone.
    }
  }

  // Sync a boost's files from disk and apply styles live without reloading
  // the page. Only reloads matching tabs when reloadTabs is true (e.g. JS edits).
  async function reloadBoost(
    boostId: string,
    options: { reloadTabs?: boolean } = {},
  ): Promise<{ boost: Boost; tabs: number; cssChanged: boolean; jsChanged: boolean }> {
    const synced = await syncBoostFiles(boostId);
    if (!synced) throw new Error("That boost no longer exists on disk.");
    const tabs = options.reloadTabs === false ? 0 : await reloadMatching(synced.boost);
    return { boost: synced.boost, tabs, cssChanged: synced.cssChanged, jsChanged: synced.jsChanged };
  }

  async function syncBoost(boostId: string): Promise<{ boost: Boost; changed: boolean; cssChanged: boolean; jsChanged: boolean }> {
    const synced = await syncBoostFiles(boostId);
    if (!synced) throw new Error("That boost no longer exists on disk.");
    return synced;
  }

  async function reloadMatching(boost: Boost): Promise<number> {
    const tabs = host
      .listTabs()
      .filter((tab) => isWebUrl(tab.url) && boostsForUrl([boost], tab.url).length > 0)
      .slice(0, 8);
    for (const tab of tabs) {
      try {
        await host.reloadTab(tab.id);
      } catch {
        // Tab may have closed; keep reloading the rest.
      }
    }
    return tabs.length;
  }

  async function ensureBoostFile(boostId: string, file: "styles.css" | "script.js"): Promise<string> {
    const folder = boostDir(boostId);
    await host.mkdir(folder);
    const path = `${folder}/${file}`;
    let fileExists = false;
    try {
      fileExists = await host.exists(path);
    } catch (error) {
      throw new Error(`Could not check ${file}: ${errorText(error)}`);
    }
    if (!fileExists) {
      await host.writeText(path, "");
    }
    return path;
  }

  async function importFromArc(sourceDir?: string): Promise<ImportResult> {
    const customDir = typeof sourceDir === "string" ? sourceDir.trim().replace(/\/$/, "") : "";
    let arcDir: string;
    if (customDir) {
      arcDir = customDir;
    } else {
      const home = host.paths().homeDir;
      if (!home) return { imported: [], skipped: [], error: "Could not find your home folder." };
      arcDir = `${home}/Library/Application Support/Arc/boosts`;
    }
    let dirExists = false;
    try {
      dirExists = await host.exists(arcDir);
    } catch (error) {
      return {
        imported: [],
        skipped: [],
        error: `Could not access ${arcDir}: ${errorText(error)}`,
      };
    }
    if (!dirExists) {
      if (customDir) {
        return { imported: [], skipped: [], error: `Folder not found: ${arcDir}` };
      }
      return {
        imported: [],
        skipped: [],
        error:
          "~/Library/Application Support/Arc/boosts wasn't found. Arc Boosts 2.0 stores boosts in Arc's Firestore DB — run `node scripts/import-arc-boosts.mjs` to extract them into ~/.config/ardia/boosts.",
      };
    }
    const imported: string[] = [];
    const skipped: string[] = [];
    let entries: { name: string; kind: string }[] = [];
    try {
      entries = await host.readDir(arcDir);
    } catch (error) {
      return { imported: [], skipped: [], error: errorText(error) };
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const folder = `${arcDir}/${entry.name}`;
      const manifestText = await readOptional(`${folder}/manifest.json`);
      if (!manifestText) {
        skipped.push(`${entry.name}: missing manifest.json`);
        continue;
      }
      let manifest: unknown;
      try {
        manifest = JSON.parse(manifestText);
      } catch {
        skipped.push(`${entry.name}: manifest.json is not valid JSON`);
        continue;
      }
      const files: Record<string, string> = {};
      const scripts = (manifest as Record<string, unknown>).content_scripts;
      if (Array.isArray(scripts)) {
        for (const script of scripts) {
          if (!script || typeof script !== "object") continue;
          const record = script as Record<string, unknown>;
          for (const key of ["css", "js"] as const) {
            const list = record[key];
            if (!Array.isArray(list)) continue;
            for (const file of list) {
              if (typeof file === "string") files[file] = await readOptional(`${folder}/${file}`);
            }
          }
        }
      }
      const taken = new Set(boosts.map((boost) => boost.id));
      const boost = arcImportBoost(manifest, files, taken, Math.random().toString(36).slice(2, 6), Date.now());
      if (!boost) {
        skipped.push(`${entry.name}: no usable site pattern`);
        continue;
      }
      const duplicateBoost = boosts.some(
        (existing) =>
          existing.name === boost.name &&
          existing.matches.join("|") === boost.matches.join("|"),
      );
      if (duplicateBoost) {
        skipped.push(`${boost.name}: already imported`);
        continue;
      }
      if (boosts.length >= LIMITS.MAX_BOOSTS) {
        skipped.push(`${boost.name}: boost limit reached`);
        continue;
      }
      try {
        await upsert(boost);
        imported.push(boost.name);
      } catch (error) {
        skipped.push(`${boost.name}: ${errorText(error)}`);
      }
    }
    return { imported, skipped };
  }

  return {
    init,
    refresh,
    list,
    get,
    upsert,
    remove,
    duplicate,
    resetEdits,
    newBoostForUrl,
    toggleForUrl,
    setAllOff,
    sidebarWidth,
    setSidebarWidth,
    sidebarSide,
    setSidebarSide,
    setPopGeom,
    watchMode: isWatchMode,
    setWatchMode,
    setWatchedBoost,
    lastLiveUpdate: () => lastUpdate,
    setDir,
    resetDir,
    addZap,
    addRule,
    startPick,
    stopPick,
    pendingPick,
    clearPick,
    onPickApplied,
    notifyPickApplied,
    onPickDone,
    notifyPickDone,
    onBoostsChanged,
    onTabEvent,
    notifyTabEvent,
    reloadMatching,
    reloadBoost,
    syncBoost,
    ensureBoostFile,
    importFromArc,
    isMountLive: (mountId: number) => liveMounts.has(mountId),
    openPanel,
    closePanel,
    togglePanel,
    syncWindowPanels,
    resolveTargetTab,
    openWindowIds: () => [...windowPanels.keys()],
    popOut,
    dockBack,
    closePopped,
    isPopped,
    panelOpen: isPanelOpen,
    panelOpens: () => panelOpens,
    dir: () => dir,
    defaultDir,
    settings: () => ({ ...settings }),
    problems: () => [...problems],
    boostDir,
  };
}

export type Engine = ReturnType<typeof createEngine>;
