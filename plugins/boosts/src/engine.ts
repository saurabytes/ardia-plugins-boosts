// Boosts engine: file-backed boost storage, registration with Ardia's page
// script/style host, and picker orchestration. All host access goes through
// the Host interface so the engine is testable with a fake host.

import {
  LIMITS,
  boostHosts,
  boostsForUrl,
  defaultBoost,
  exampleBoosts,
  generateCss,
  generateJs,
  hostOf,
  isWebUrl,
  makeBoostId,
  parseWebUrl,
  patternForHost,
  primaryBoostForUrl,
  resetBoostEdits,
  sanitizeBoost,
  serializeBoostJson,
  themeSpecFor,
  upsertDeclaration,
  validSelector,
  zapSelector,
  LAYER_CODE,
  type Boost,
  type Rule,
  type Zap,
} from "./boosts.ts";
import {
  PICKER_CODE,
  PICKER_ID,
  TOPIC_PICK_APPLIED,
  TOPIC_PICK_PROBE,
  TOPIC_PICK_START,
  TOPIC_PICK_STOP,
  TOPIC_ZAP_CHECK,
} from "./picker.ts";

const BOOSTS_PAGE_PREFIX = "ardia://plugin/boosts/";
const BOOSTS_PANEL_PAGE = /^ardia:\/\/plugin\/boosts\/(?:panel|popout)-/i;
const PICK_TIMEOUT_MS = 180000;
const SCRIPTS_READY_MS = 3000;
const PICKER_READY_MS = 6000;
const MAX_SCRIPT_MATCHES = 32;
const MAX_SCRIPTS = 32;
// Idle pickers kept on boosted sites, so most picks need no reload. Two scripts
// at most, leaving room for the boosts' own.
const RESIDENT_SCRIPTS = 2;
const PROBE_MS = 400;
const ZAP_CHECK_MS = 500;
// Every style update reloads Ardia's extension, so quick edits are gathered.
const STYLE_QUIET_MS = 200;
const STYLE_CAP_MS = 600;
const MERGE_MS = 1500;

export interface SplitLike {
  id: string;
  windowId: string;
  tabs: string[];
  orientation?: "horizontal" | "vertical";
  sizes?: number[];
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
  // Calls back each time Ardia has finished putting registered scripts and
  // styles into the browser, which happens after the register call returns.
  onScriptsReady?(listener: () => void): () => void;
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
  windowExists?(windowId: string): Promise<boolean>;
  focusTab?(tabId: string): Promise<void>;
  closeTab?(tabId: string): Promise<void>;
  broadcast(topic: string, payload: unknown): number;
  notify(title: string, body: string): Promise<void>;
  registerSlot(options: {
    slot: string;
    key?: string;
    mode?: "prepend" | "append" | "wrap" | "replace";
    view: string;
    export?: string;
    props?: unknown;
  }): Promise<number>;
  // The version of Ardia this runs in, such as "0.2.53-nightly.8".
  ardiaVersion?(): Promise<string>;
  registerDock?(options: {
    id: string;
    title: string;
    edge: "left" | "right";
    view: string;
    export?: string;
    props?: unknown;
  }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
}

// How the panel opens: in Ardia's own dock (the default), which every window
// shows; beside the page of one tab ("tab"), where every tab opens its own; or
// as a split pane beside the page, one per window.
export type PanelStyle = "dock" | "tab" | "split";

// What a tab's own panel is tracked by. The others go by their window id.
export function tabPanelKey(tabId: string): string {
  return `tab:${tabId}`;
}

// Before this version a page wrapped by a plugin went blank after a click in
// the plugin's part (ardia-browser/ardia#13680).
export const PAGE_WRAP_VERSION = "0.2.53-nightly.8";

export function keepsWrappedPage(version: string): boolean {
  const parse = (text: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.(\d+))?/i.exec(text.trim());
  const have = parse(version);
  const need = parse(PAGE_WRAP_VERSION)!;
  if (!have) return false;
  for (const part of [1, 2, 3]) {
    const diff = Number(have[part]) - Number(need[part]);
    if (diff !== 0) return diff > 0;
  }
  // A finished release comes after its nightlies.
  if (!have[4]) return !version.includes("-");
  return have[4].toLowerCase() === need[4] && Number(have[5]) >= Number(need[5]);
}

export const PANEL_WIDTH = { min: 280, max: 640, fallback: 360 };

export interface Settings {
  dir?: string;
  allOff?: boolean;
  watchMode?: boolean;
  seeded?: boolean;
  sidebarSide?: "left" | "right";
  panel?: PanelStyle;
  // Width of the "tab" style's panels. Ardia sizes the other two.
  panelWidth?: number;
}

// One change to a boost. A missing side means the boost did not exist then.
interface HistoryEntry {
  boostId: string;
  before: Boost | null;
  after: Boost | null;
}

export interface HistoryStep {
  boostId: string;
  boostName: string;
  what: string;
  exists: boolean;
  needsReload: boolean;
}

const MAX_HISTORY = 50;

const FIELD_NAMES: Partial<Record<keyof Boost, string>> = {
  name: "name",
  matches: "site patterns",
  enabled: "on/off",
  tint: "tint",
  font: "font",
  scale: "text size",
  textCase: "text case",
  zaps: "zaps",
  rules: "CSS rules",
  css: "custom CSS",
  js: "custom JavaScript",
  runAt: "script settings",
  world: "script settings",
};

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function changedFields(a: Boost, b: Boost): (keyof Boost)[] {
  return (Object.keys(b) as (keyof Boost)[]).filter(
    (field) => field !== "id" && field !== "createdAt" && field !== "updatedAt" && !sameValue(a[field], b[field]),
  );
}

function describeChange({ before, after }: HistoryEntry): string {
  if (!before) return "new boost";
  if (!after) return "delete";
  const names = [...new Set(changedFields(before, after).map((field) => FIELD_NAMES[field] ?? "color"))];
  return names.length > 2 ? "several settings" : names.join(" and ");
}

export interface LiveUpdate {
  boostId: string;
  boostName: string;
  kind: "css" | "js" | "both";
  files: ("boost.json" | "styles.css" | "script.js")[];
  at: number;
}

const SETTINGS_KEY = "boosts.settings.v1";

function styleId(boostId: string): string {
  return `boost-${boostId}-style`;
}

function scriptId(boostId: string): string {
  return `boost-${boostId}-script`;
}

function residentId(index: number): string {
  return `boosts-resident-${index}`;
}

function sameZap(a: Zap, b: Zap): boolean {
  return a.selector === b.selector && a.relatedSelector === b.relatedSelector;
}

// Whether a page's address is the tab's. Ardia may report a tab without a
// scheme, and the fragment does not change which page it is.
function samePage(tabUrl: string, href: string): boolean {
  const a = parseWebUrl(tabUrl);
  const b = parseWebUrl(href);
  if (!a || !b) return tabUrl === href;
  return a.hostname === b.hostname && a.port === b.port && a.pathname === b.pathname && a.search === b.search;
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
    pageUrl: string;
    slotHandle: number;
    panelTabId: string;
    popWindowId?: string;
    popLittle?: boolean;
    targetTabId: string;
    side: "left" | "right";
    popped: boolean;
    // Drawn around the page of targetTabId, for that tab only, instead of in a
    // tab of its own.
    inline?: boolean;
    // Belongs to targetTabId alone, drawn in it or popped out of it.
    ownTab?: boolean;
    // Whether Ardia has ever reported this tab / window. A pop-out that was
    // never reported cannot be declared closed just because it is not listed.
    tabSeen: boolean;
    windowSeen: boolean;
  }
  // By window id, plus one entry per tab that has its own panel.
  const windowPanels = new Map<string, WindowPanel>();
  const liveMounts = new Map<number, WindowPanel>();
  // Ardia's own dock, used by the "dock" style only. It belongs to the whole
  // browser rather than one window, so there is at most one.
  const DOCK_WATCH_KEY = "dock";
  let nativeDock: { mountId: number; handle: number; side: "left" | "right" } | null = null;
  // Mounts whose tab or window is still opening. Their view may already be
  // rendering, so they count as live.
  const openingMounts = new Set<number>();
  // Page keys carry a per-run id so panel tabs restored from an earlier run
  // can never attach to a mount from this one.
  const sessionId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  let nextMountId = 0;
  let canWrapPage = false;
  let panelError = "";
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

  // Everything that reads or writes boost files runs one at a time, so
  // overlapping edits build on each other instead of overwriting.
  let fileOpQueue: Promise<unknown> = Promise.resolve();
  function enqueueFileOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = fileOpQueue.then(fn, fn);
    fileOpQueue = next.then(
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

  // The tab a panel or command acts on. With a windowId this never leaves that
  // window while it still has tabs, so one window's panel cannot read, zap, or
  // reload another window's page. A pop-out whose original window is gone
  // follows the most recent web tab instead.
  function resolveTargetTab(windowId?: string): TabLike | null {
    const scoped = windowId !== undefined && windowId.trim() !== "" && windowId !== DEFAULT_WINDOW;
    const direct = host.activeTab();
    if (direct && isWebUrl(direct.url)) rememberWebTab(direct);
    if (direct && !isBoostsPageUrl(direct.url) && (!scoped || direct.windowId === windowId)) return direct;

    const tabs = host.listTabs();
    const byRecency = (a: TabLike, b: TabLike) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0);
    if (scoped) {
      const inWindow = tabs.filter((t) => t.windowId === windowId);
      const pages = inWindow.filter((t) => !isBoostsPageUrl(t.url));
      const tracked = windowPanels.get(windowId);
      const paired = tracked ? pages.find((t) => t.id === tracked.targetTabId) : undefined;
      if (paired && (paired.active || direct?.id === tracked?.panelTabId)) {
        rememberWebTab(paired);
        return paired;
      }
      const remembered = lastWebTabByWindow.get(windowId);
      const found =
        pages.filter((t) => t.active && isWebUrl(t.url)).sort(byRecency)[0] ??
        pages.find((t) => t.active) ??
        pages.find((t) => t.id === remembered?.id) ??
        pages.filter((t) => isWebUrl(t.url)).sort(byRecency)[0] ??
        pages[0];
      if (found) {
        rememberWebTab(found);
        return found;
      }
      if (inWindow.length > 0) return null;
    }
    const webTabs = tabs.filter((t) => isWebUrl(t.url));
    const last = lastWebTabGlobal ? webTabs.find((t) => t.id === lastWebTabGlobal?.id) : undefined;
    const activeWeb = webTabs.filter((t) => t.active);
    const web = last ?? (activeWeb.length > 0 ? activeWeb : webTabs).sort(byRecency)[0];
    if (web) {
      rememberWebTab(web);
      return web;
    }
    return tabs.find((t) => t.active && !isBoostsPageUrl(t.url)) ?? tabs.find((t) => !isBoostsPageUrl(t.url)) ?? null;
  }

  function tabById(tabId: string): TabLike | null {
    return host.listTabs().find((tab) => tab.id === tabId) ?? null;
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

  // The focused pop-out, when it belongs to one tab.
  function focusedTabPopout(): WindowPanel | undefined {
    const direct = host.activeTab();
    if (!direct || !isBoostsPageUrl(direct.url)) return undefined;
    return [...windowPanels.values()].find((entry) => entry.ownTab && entry.panelTabId === direct.id);
  }

  // What a keyboard or menu command should act on, including when the Boosts
  // pane or pop-out itself has focus.
  function commandTarget(): TabLike | null {
    const popout = focusedTabPopout();
    if (popout) return tabById(popout.targetTabId);
    return resolveTargetTab(resolveWindowKey());
  }

  function failPanel(message: string, error?: unknown): false {
    panelError = error === undefined ? message : `${message} ${errorText(error)}`;
    return false;
  }

  function panelKey(entry: WindowPanel): string {
    return entry.ownTab ? tabPanelKey(entry.targetTabId) : entry.windowId;
  }

  function tabPanel(tab: TabLike | null): WindowPanel | undefined {
    return tab ? windowPanels.get(tabPanelKey(tab.id)) : undefined;
  }

  function trackPanel(entry: WindowPanel): void {
    windowPanels.set(panelKey(entry), entry);
    liveMounts.set(entry.mountId, entry);
  }

  function forgetPanel(entry: WindowPanel): void {
    liveMounts.delete(entry.mountId);
    const key = panelKey(entry);
    if (windowPanels.get(key)?.mountId === entry.mountId) windowPanels.delete(key);
    if (!windowPanels.has(key)) watchedBoosts.delete(key);
    void syncSubWatches();
  }

  async function unregisterSlot(handle: number): Promise<void> {
    try {
      await host.unregisterMount(handle);
    } catch {
      // The mount may already be gone.
    }
  }

  async function windowExists(windowId: string | undefined): Promise<boolean> {
    if (!windowId || !host.windowExists) return false;
    try {
      return await host.windowExists(windowId);
    } catch {
      return false;
    }
  }

  // Little Ardia tabs may be missing from the tab list, so a pop-out only
  // counts as closed once something that used to report it stops doing so.
  async function isEntryAlive(entry: WindowPanel): Promise<boolean> {
    const tabs = host.listTabs();
    if (entry.ownTab) {
      const tab = tabs.find((t) => t.id === entry.targetTabId);
      if (!tab) return false;
      // The tab may have been dragged to another window.
      entry.windowId = windowKeyOf(tab);
      if (entry.inline) return true;
    }
    if (!entry.panelTabId) {
      entry.panelTabId = tabs.find((t) => t.url.toLowerCase() === entry.pageUrl.toLowerCase())?.id ?? "";
    }
    if (entry.panelTabId && tabs.some((t) => t.id === entry.panelTabId)) {
      entry.tabSeen = true;
      return true;
    }
    if (entry.tabSeen || !entry.popped) return false;
    if (await windowExists(entry.popWindowId)) {
      entry.windowSeen = true;
      return true;
    }
    return !entry.windowSeen;
  }

  // Closes a panel's tab or window, then forgets it. Returns false, still
  // tracking the panel, when Ardia would not close it.
  async function disposePanelEntry(entry: WindowPanel): Promise<boolean> {
    if (entry.popped && entry.popWindowId && host.closeWindow) {
      try {
        await host.closeWindow(entry.popWindowId, entry.popLittle);
      } catch (error) {
        // Already closed is fine; still open is not.
        if (await windowExists(entry.popWindowId)) return failPanel("Ardia could not close the Boosts window.", error);
      }
    }
    if (entry.panelTabId && host.closeTab && host.listTabs().some((t) => t.id === entry.panelTabId)) {
      try {
        await host.closeTab(entry.panelTabId);
      } catch (error) {
        return failPanel("Ardia could not close the Boosts tab.", error);
      }
    }
    forgetPanel(entry);
    await unregisterSlot(entry.slotHandle);
    return true;
  }

  // Closes the panel a new one just replaced. If Ardia will not close it, the
  // new one goes instead, so a window never ends up with two.
  async function finishReplacing(old: WindowPanel, next: WindowPanel): Promise<boolean> {
    if (await disposePanelEntry(old)) return true;
    const reason = panelError;
    await disposePanelEntry(next);
    trackPanel(old);
    return failPanel(reason);
  }

  async function windowSplits(windowId: string): Promise<SplitLike[]> {
    return host.listSplits ? host.listSplits(windowId === DEFAULT_WINDOW ? undefined : windowId) : [];
  }

  // Ardia splits hold at most three panes, and adding a side panel to a
  // stacked split would flatten it. Both cases use a pop-out instead.
  async function hasRoomForPanel(windowId: string, targetTabId: string, panelTabId: string): Promise<boolean> {
    try {
      const split = (await windowSplits(windowId)).find((s) => s.tabs.includes(targetTabId));
      const others = split ? split.tabs.filter((id) => id !== panelTabId) : [];
      return others.length < 2 || (others.length === 2 && split?.orientation !== "vertical");
    } catch {
      return true;
    }
  }

  async function resizeSplit(splitId: string, sizes: number[]): Promise<void> {
    try {
      await host.resizeSplit?.(splitId, sizes);
    } catch {
      // Resizing is best-effort.
    }
  }

  async function pairSplitForTab(
    windowId: string,
    panelTabId: string,
    targetTabId: string,
    side: "left" | "right",
  ): Promise<void> {
    if (!host.createSplit) throw new Error("Split view is not available.");
    if ((await windowSplits(windowId)).some((s) => s.tabs.includes(panelTabId))) {
      try {
        await host.removeSplitTab?.(panelTabId);
      } catch {
        // Already out of its split.
      }
    }
    const current = (await windowSplits(windowId)).find((s) => s.tabs.includes(targetTabId));
    const others = current ? current.tabs.filter((id) => id !== panelTabId) : [targetTabId];
    // Keep the user's own pane proportions inside the space left over.
    const weights = others.map((id) => (current?.sizes ? current.sizes[current.tabs.indexOf(id)] || 1 : 1));
    const panelShare = others.length === 2 ? 26 : 28;
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const otherSizes = weights.map((weight) => ((100 - panelShare) * weight) / total);
    if (current) await host.separateSplit?.(current.id);
    try {
      const created = await host.createSplit(
        side === "left" ? [panelTabId, ...others] : [...others, panelTabId],
        "horizontal",
      );
      await resizeSplit(created.id, side === "left" ? [panelShare, ...otherSizes] : [...otherSizes, panelShare]);
    } catch (error) {
      if (current && others.length > 1) {
        try {
          const restored = await host.createSplit(others, current.orientation ?? "horizontal");
          await resizeSplit(restored.id, weights);
        } catch {
          // The original error is the one worth reporting.
        }
      }
      throw error;
    }
  }

  async function registerPanelPage(
    kind: "split" | "popout",
    wKey: string,
    ownTabId?: string,
  ): Promise<{ mountId: number; pageUrl: string; slotHandle: number }> {
    const mountId = ++nextMountId;
    const pageKey = `boosts/${kind === "split" ? "panel" : "popout"}-${sessionId}-${mountId}`;
    openingMounts.add(mountId);
    try {
      const slotHandle = await host.registerSlot({
        slot: "page.root",
        key: pageKey,
        mode: "replace",
        view: "src/panel.tsx",
        export: "default",
        props: { mode: kind, windowId: wKey, mountId, ...(ownTabId === undefined ? {} : { tabId: ownTabId }) },
      });
      return { mountId, pageUrl: `ardia://plugin/${pageKey}`, slotHandle };
    } catch (error) {
      openingMounts.delete(mountId);
      throw error;
    }
  }

  // Draws the panel beside the page by wrapping one tab's page area. Ardia keeps
  // the wrapper, and the panel's state, while that tab is in the background, so
  // coming back to it never changes the page's width.
  async function openTabPanelUnlocked(wKey: string, targetTab: TabLike, side: "left" | "right"): Promise<boolean> {
    if (!canWrapPage) return failPanel(`This panel style needs Ardia ${PAGE_WRAP_VERSION} or later.`);
    const own = tabPanel(targetTab);
    const inWindow = windowPanels.get(wKey);
    if (own?.inline) return inWindow ? disposePanelEntry(inWindow) : true;
    const mountId = ++nextMountId;
    openingMounts.add(mountId);
    let entry: WindowPanel;
    try {
      const slotHandle = await host.registerSlot({
        slot: "content.root",
        key: targetTab.id,
        mode: "wrap",
        view: "src/panel.tsx",
        export: "default",
        props: { mode: "tab", windowId: wKey, tabId: targetTab.id, mountId },
      });
      entry = {
        mountId,
        windowId: wKey,
        pageUrl: "",
        slotHandle,
        panelTabId: "",
        targetTabId: targetTab.id,
        side,
        popped: false,
        inline: true,
        ownTab: true,
        tabSeen: false,
        windowSeen: false,
      };
      trackPanel(entry);
    } catch (error) {
      return failPanel("Could not open the Boosts panel.", error);
    } finally {
      openingMounts.delete(mountId);
    }
    // Pop-outs this one takes over from.
    for (const old of [own, inWindow]) if (old && !(await finishReplacing(old, entry))) return false;
    return true;
  }

  // The other panels are Ardia pages of their own: a split pane beside the tab,
  // or a separate window. Other windows are left alone.
  async function openSplitPanelUnlocked(wKey: string, targetTab: TabLike, side: "left" | "right"): Promise<boolean> {
    const existing = windowPanels.get(wKey);
    const alive = existing ? await isEntryAlive(existing) : false;
    if (existing && alive && !existing.popped && existing.targetTabId === targetTab.id && existing.side === side) {
      return true;
    }
    if (!(await hasRoomForPanel(wKey, targetTab.id, existing?.panelTabId ?? ""))) {
      return openPopoutUnlocked(wKey, targetTab);
    }
    // Reuse the pane when switching sides or moving to another tab.
    if (existing && alive && !existing.popped) {
      try {
        await pairSplitForTab(wKey, existing.panelTabId, targetTab.id, side);
        existing.targetTabId = targetTab.id;
        existing.side = side;
        return true;
      } catch {
        // Fall through to a fresh pane.
      }
    }
    // A pop-out stays open until its replacement is ready.
    const replaced = existing && alive && existing.popped ? existing : null;
    if (existing && !replaced && !(await disposePanelEntry(existing))) return false;
    if (!host.newTab || !host.createSplit) return failPanel("This Ardia build has no split view support.");

    let page: Awaited<ReturnType<typeof registerPanelPage>>;
    try {
      page = await registerPanelPage("split", wKey);
    } catch (error) {
      return failPanel("Could not open the Boosts panel.", error);
    }
    let panelTabId = "";
    let entry: WindowPanel;
    try {
      const opened = await host.newTab({
        window: wKey === DEFAULT_WINDOW ? undefined : wKey,
        profile: targetTab.profile,
        url: page.pageUrl,
        background: true,
      });
      panelTabId = opened.tabId;
      await pairSplitForTab(wKey, panelTabId, targetTab.id, side);
      entry = {
        ...page,
        windowId: wKey,
        panelTabId,
        targetTabId: targetTab.id,
        side,
        popped: false,
        tabSeen: true,
        windowSeen: false,
      };
      trackPanel(entry);
    } catch (error) {
      if (panelTabId) {
        try {
          await host.closeTab?.(panelTabId);
        } catch {
          // The tab may already be gone.
        }
      }
      if (!replaced) watchedBoosts.delete(wKey);
      await unregisterSlot(page.slotHandle);
      return failPanel("Could not open the Boosts panel.", error);
    } finally {
      openingMounts.delete(page.mountId);
    }
    return replaced ? finishReplacing(replaced, entry) : true;
  }

  // With ownTab the window stays with that tab. Otherwise it follows the active
  // tab of the window it came from.
  async function openPopoutUnlocked(wKey: string, targetTab: TabLike | null, ownTab = false): Promise<boolean> {
    const existing = ownTab ? tabPanel(targetTab) : windowPanels.get(wKey);
    const alive = existing ? await isEntryAlive(existing) : false;
    if (existing && alive && existing.popped) {
      try {
        await host.focusTab?.(existing.panelTabId);
        return true;
      } catch {
        // Focus can fail for a window that is open. Only reopen when nothing
        // confirms that it still exists.
        if (existing.tabSeen || existing.windowSeen) return true;
      }
    }
    const replaced = existing && alive && !existing.popped ? existing : null;
    if (existing && !replaced && !(await disposePanelEntry(existing))) return false;
    if (!host.openWindow) return failPanel("This Ardia build cannot open a Boosts window.");

    let page: Awaited<ReturnType<typeof registerPanelPage>>;
    try {
      page = await registerPanelPage("popout", wKey, ownTab ? targetTab?.id : undefined);
    } catch (error) {
      return failPanel("Could not open the Boosts window.", error);
    }
    let entry: WindowPanel;
    try {
      const opened = (await host.openWindow(page.pageUrl)) || {};
      entry = {
        ...page,
        windowId: wKey,
        panelTabId: opened.tabId ?? "",
        popWindowId: opened.windowId || undefined,
        popLittle: opened.little,
        targetTabId: targetTab?.id ?? "",
        side: sidebarSide(),
        popped: true,
        ownTab,
        tabSeen: false,
        windowSeen: false,
      };
      trackPanel(entry);
      await isEntryAlive(entry);
    } catch (error) {
      await unregisterSlot(page.slotHandle);
      return failPanel("Could not open the Boosts window.", error);
    } finally {
      openingMounts.delete(page.mountId);
    }
    return replaced ? finishReplacing(replaced, entry) : true;
  }

  async function closeDockUnlocked(): Promise<boolean> {
    if (!nativeDock) return true;
    try {
      await host.unregisterMount(nativeDock.handle);
    } catch (error) {
      return failPanel("Ardia could not close the Boosts dock.", error);
    }
    nativeDock = null;
    watchedBoosts.delete(DOCK_WATCH_KEY);
    void syncSubWatches();
    return true;
  }

  // Registering the same dock id again replaces the old one in a single step,
  // so changing sides never shows two docks or none.
  async function mountDockUnlocked(side: "left" | "right"): Promise<boolean> {
    if (nativeDock?.side === side) return true;
    if (!host.registerDock) return failPanel("This Ardia build has no dock support.");
    const mountId = ++nextMountId;
    openingMounts.add(mountId);
    try {
      const handle = await host.registerDock({
        id: "boosts.panel",
        title: "Boosts",
        edge: side,
        view: "src/panel.tsx",
        export: "default",
        props: { mode: "dock", mountId },
      });
      const old = nativeDock;
      nativeDock = { mountId, handle, side };
      if (old) await unregisterSlot(old.handle);
      return true;
    } catch (error) {
      return failPanel("Could not dock the Boosts panel.", error);
    } finally {
      openingMounts.delete(mountId);
    }
  }

  // The dock shows in every window, so it replaces every other Boosts panel.
  async function openDockUnlocked(): Promise<boolean> {
    if (!(await mountDockUnlocked(sidebarSide()))) return false;
    for (const entry of [...windowPanels.values()]) {
      if (await disposePanelEntry(entry)) continue;
      const reason = panelError;
      await closeDockUnlocked();
      return failPanel(reason);
    }
    return true;
  }

  // Swaps the dock for the per-window panel that `open` creates. Whichever one
  // cannot be completed leaves the other in place.
  async function replaceDock(wKey: string, open: () => Promise<boolean>): Promise<boolean> {
    if (!(await open())) return false;
    if (await closeDockUnlocked()) return true;
    const reason = panelError;
    const entry = windowPanels.get(wKey);
    if (entry) await disposePanelEntry(entry);
    return failPanel(reason);
  }

  function panelStyle(): PanelStyle {
    if (settings.panel === "tab" && canWrapPage) return "tab";
    return settings.panel === "split" ? "split" : "dock";
  }

  // Saves a panel setting around the move that applies it. The value is in
  // place before the move, because the moved panel reads it as it first draws.
  async function withSetting<K extends "panel" | "sidebarSide">(
    key: K,
    value: Settings[K],
    move: () => Promise<boolean>,
  ): Promise<boolean> {
    const old = settings[key];
    settings = { ...settings, [key]: value };
    let moved = false;
    try {
      moved = await move();
    } finally {
      if (!moved) settings = { ...settings, [key]: old };
    }
    if (moved) await host.storageSet(SETTINGS_KEY, settings);
    return moved;
  }

  // Changes how the panel opens and moves the one in this window to match.
  // The old style stays if that move fails.
  // With a tabId, that tab's panel moves, active or not.
  function setPanelStyle(style: PanelStyle, windowId?: string, tabId?: string): Promise<boolean> {
    return panelAction(async () => {
      if (style === panelStyle()) return true;
      const wKey = resolveWindowKey(windowId);
      const moved = await withSetting("panel", style, async () => {
        if (style === "tab" && !canWrapPage) return failPanel(`This panel style needs Ardia ${PAGE_WRAP_VERSION} or later.`);
        if (style !== "dock" && nativeDock) return replaceDock(wKey, () => besideUnlocked(wKey));
        const here = windowPanels.get(wKey) ?? tabPanel(tabId === undefined ? resolveTargetTab(wKey) : tabById(tabId));
        return !here || here.popped || dockUnlocked(wKey, here.ownTab ? tabId : undefined);
      });
      if (!moved) return false;
      let ok = true;
      for (const entry of [...windowPanels.values()]) {
        const fits = entry.popped || (style !== "dock" && Boolean(entry.inline) === (style === "tab"));
        if (!fits && !(await disposePanelEntry(entry))) ok = false;
      }
      return ok;
    });
  }

  // Queued panel operation that starts with a clean error state.
  function panelAction(fn: () => Promise<boolean>): Promise<boolean> {
    return enqueuePanelOp(async () => {
      panelError = "";
      return fn();
    });
  }

  // Puts the panel in its place beside the page, whatever the style.
  function dockUnlocked(windowId?: string, tabId?: string): Promise<boolean> {
    return panelStyle() === "dock" ? openDockUnlocked() : besideUnlocked(windowId, tabId);
  }

  // Opens a panel for the current tab only, or this window's split pane.
  // With a tabId it opens for that tab, active or not.
  async function besideUnlocked(windowId?: string, tabId?: string): Promise<boolean> {
    const targetTab = tabId === undefined ? resolveTargetTab(windowId) : tabById(tabId);
    if (!targetTab) return failPanel("Open a tab in this window first, then open Boosts.");
    const wKey = tabId === undefined && windowId && windowId.trim() ? windowId : windowKeyOf(targetTab);
    if (panelStyle() === "tab") return openTabPanelUnlocked(wKey, targetTab, sidebarSide());
    if (!(await openSplitPanelUnlocked(wKey, targetTab, sidebarSide()))) return false;
    // A pop-out left from the "tab" style has now been replaced.
    const own = tabPanel(targetTab);
    const next = windowPanels.get(wKey);
    return own && next ? finishReplacing(own, next) : true;
  }

  // Makes sure a panel is showing. A pop-out already does that job, so it is
  // left where it is; dockBack() is the way to dock it.
  function openPanel(windowId?: string, tabId?: string): Promise<boolean> {
    return panelAction(async () => {
      if (nativeDock) return true;
      const wKey = resolveWindowKey(windowId);
      const targetTab = tabId === undefined ? resolveTargetTab(wKey) : tabById(tabId);
      for (const existing of [windowPanels.get(wKey), tabPanel(targetTab)]) {
        if (existing?.popped && (await isEntryAlive(existing))) return true;
      }
      return dockUnlocked(windowId, targetTab ? tabId : undefined);
    });
  }

  // With a tabId, puts that tab's pop-out back in it and shows the tab.
  function dockBack(windowId?: string, tabId?: string): Promise<boolean> {
    return panelAction(async () => {
      if (!(await dockUnlocked(windowId, tabId))) return false;
      if (tabId !== undefined) await showTab(tabId);
      return true;
    });
  }

  async function showTab(tabId: string): Promise<void> {
    if (tabById(tabId)?.active) return;
    try {
      await host.focusTab?.(tabId);
    } catch {
      // The tab stays in the background.
    }
  }

  // With a tabId, the pop-out takes the place of that tab's own panel and stays
  // with the tab.
  function popOut(windowId?: string, tabId?: string): Promise<boolean> {
    return panelAction(async () => {
      if (tabId !== undefined) {
        const tab = tabById(tabId);
        return tab ? openPopoutUnlocked(windowKeyOf(tab), tab, true) : failPanel("That tab is closed.");
      }
      const targetTab = resolveTargetTab(windowId);
      const wKey = windowId && windowId.trim() ? windowId : windowKeyOf(targetTab);
      return replaceDock(wKey, () => openPopoutUnlocked(wKey, targetTab));
    });
  }

  function closePanel(windowId?: string, mountId?: number): Promise<boolean> {
    return panelAction(async () => {
      if (nativeDock && mountId === nativeDock.mountId) return closeDockUnlocked();
      const direct = host.activeTab();
      // The static ardia://plugin/boosts/panel page has no window or mount.
      if (!windowId && mountId === undefined && direct && isBoostsPageUrl(direct.url)) {
        const tracked = [...windowPanels.values()].some((entry) => entry.panelTabId === direct.id);
        if (!tracked) {
          try {
            await host.closeTab?.(direct.id);
            return true;
          } catch (error) {
            return failPanel("Ardia could not close the Boosts tab.", error);
          }
        }
      }
      const byMount = mountId === undefined ? undefined : liveMounts.get(mountId);
      // A tab's own panel closes alone.
      if (byMount?.ownTab) return disposePanelEntry(byMount);
      const wKey = resolveWindowKey(windowId);
      const byWindow = windowPanels.get(wKey) ?? (mountId === undefined ? tabPanel(resolveTargetTab(wKey)) : undefined);
      let ok = mountId === undefined ? await closeDockUnlocked() : true;
      for (const entry of new Set([byWindow, byMount])) {
        if (entry && !(await disposePanelEntry(entry))) ok = false;
      }
      return ok;
    });
  }

  // Resolves true when a panel was opened or brought to the current tab, false
  // when it was closed or a pop-out was docked back into a split. Failures land
  // in lastPanelError().
  function togglePanel(windowId?: string): Promise<boolean> {
    return panelAction(async () => {
      const wKey = resolveWindowKey(windowId);
      const existing =
        (windowId ? undefined : focusedTabPopout()) ?? windowPanels.get(wKey) ?? tabPanel(resolveTargetTab(wKey));
      if (panelStyle() === "dock") {
        if (nativeDock) {
          await closeDockUnlocked();
          return false;
        }
        if (existing && (await isEntryAlive(existing))) {
          await disposePanelEntry(existing);
          return false;
        }
        return openDockUnlocked();
      }
      if (existing && (await isEntryAlive(existing))) {
        const targetTab = existing.ownTab ? tabById(existing.targetTabId) : resolveTargetTab(wKey);
        if (existing.popped) {
          if (existing.ownTab) {
            if (await besideUnlocked(wKey, existing.targetTabId)) await showTab(existing.targetTabId);
          } else if (targetTab) await besideUnlocked(wKey);
          else await disposePanelEntry(existing);
          return false;
        }
        // Parked beside a tab that is no longer showing: bring it here.
        if (!existing.inline && targetTab && targetTab.id !== existing.targetTabId) {
          return openSplitPanelUnlocked(wKey, targetTab, sidebarSide());
        }
        await disposePanelEntry(existing);
        return false;
      }
      return dockUnlocked(windowId);
    });
  }

  function isPopped(windowId?: string): boolean {
    if (windowId) return [...windowPanels.values()].some((entry) => entry.popped && entry.windowId === windowId);
    const active = windowPanels.get(resolveWindowKey());
    if (active) return active.popped;
    return [...windowPanels.values()].some((entry) => entry.popped);
  }

  function isPanelOpen(windowId?: string): boolean {
    return nativeDock !== null || [...windowPanels.values()].some((entry) => !windowId || entry.windowId === windowId);
  }

  function syncWindowPanels(options?: { checkClosed?: boolean }): Promise<void> {
    const direct = host.activeTab();
    if (direct && isWebUrl(direct.url)) rememberWebTab(direct);
    if (windowPanels.size === 0) return Promise.resolve();
    if (!options?.checkClosed && [...windowPanels.values()].every((entry) => entry.panelTabId || entry.inline)) return Promise.resolve();
    return enqueuePanelOp(async () => {
      for (const entry of [...windowPanels.values()]) {
        if (!(await isEntryAlive(entry))) await disposePanelEntry(entry);
      }
    });
  }

  // Panel tabs left over from an earlier run (Ardia restart, plugin reload)
  // have no mount behind them, so they are closed rather than left blank.
  function closeStaleTabs(): Promise<void> {
    const isStale = (tab: TabLike) => BOOSTS_PANEL_PAGE.test(tab.url) && !tab.url.toLowerCase().includes(`-${sessionId}-`);
    if (!host.listTabs().some(isStale)) return Promise.resolve();
    return enqueuePanelOp(async () => {
      for (const tab of host.listTabs().filter(isStale)) {
        try {
          await host.closeTab?.(tab.id);
        } catch {
          // Already closing.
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
  const appliedBoosts = new Map<string, Boost>();
  let layerKey = "[]";
  let layerCount = 0;
  const appliedJs = new Map<string, string>();
  const registeredScripts = new Map<string, string>();
  // The patterns each resident picker script holds; unset until first synced.
  const residentChunks: (string[] | undefined)[] = [];
  let applyingAll = false;
  // Settles once Ardia has loaded the latest registration change.
  let loading: Promise<void> = Promise.resolve();
  const pendingStyles = new Map<string, { boost: Boost; css: string; since: number; timer: ReturnType<typeof setTimeout> }>();
  const sentCss = new Map<string, string>();
  const styleSentAt = new Map<string, number>();

  // Call before a change that reloads Ardia's extension, so its ready event
  // cannot be missed.
  function changing(): void {
    loading = scriptsReady();
  }

  function registerStyle(boost: Boost, css: string): void {
    changing();
    host.registerStyle({ id: styleId(boost.id), matches: boost.matches, excludeMatches: [], css, allFrames: false });
    sentCss.set(boost.id, css);
  }

  function sendStyle(boost: Boost, css: string): boolean {
    if (sentCss.get(boost.id) === css) return false;
    if (host.updateStyle) {
      changing();
      try {
        host.updateStyle(styleId(boost.id), css);
        sentCss.set(boost.id, css);
      } catch {
        registerStyle(boost, css);
      }
    } else {
      registerStyle(boost, css);
    }
    styleSentAt.set(boost.id, Date.now());
    return true;
  }

  // The first change after a quiet moment goes at once. Ones that follow wait
  // for a pause, but never so long that a slider drag stops showing.
  function queueStyle(boost: Boost, css: string): void {
    const now = Date.now();
    const pending = pendingStyles.get(boost.id);
    if (!pending && now - (styleSentAt.get(boost.id) ?? 0) >= STYLE_QUIET_MS) {
      sendStyle(boost, css);
      return;
    }
    if (pending) clearTimeout(pending.timer);
    const since = pending?.since ?? now;
    const wait = Math.max(0, Math.min(STYLE_QUIET_MS, since + STYLE_CAP_MS - now));
    pendingStyles.set(boost.id, { boost, css, since, timer: setTimeout(() => flushStyle(boost.id), wait) });
  }

  function dropStyle(boostId: string): void {
    const pending = pendingStyles.get(boostId);
    if (pending) clearTimeout(pending.timer);
    pendingStyles.delete(boostId);
  }

  function flushStyle(boostId: string): boolean {
    const pending = pendingStyles.get(boostId);
    if (!pending) return false;
    dropStyle(boostId);
    try {
      return sendStyle(pending.boost, pending.css);
    } catch (error) {
      // Forgotten, so the next apply tries again.
      appliedSignatures.delete(boostId);
      console.warn("[Boosts]", `${pending.boost.name}: ${errorText(error)}`);
      return false;
    }
  }

  // Sends every waiting style now. True when anything was sent.
  function flushStyles(): boolean {
    let sent = false;
    for (const id of [...pendingStyles.keys()]) sent = flushStyle(id) || sent;
    return sent;
  }

  function removeStyle(boostId: string): void {
    dropStyle(boostId);
    registeredStyleMatches.delete(boostId);
    sentCss.delete(boostId);
    styleSentAt.delete(boostId);
    if (host.unregisterStyle(styleId(boostId))) changing();
  }

  function removeScript(boostId: string): void {
    registeredScripts.delete(boostId);
    if (host.unregisterScript(scriptId(boostId))) changing();
  }

  // Resident pickers are a convenience, so they give up their room when a
  // script that matters does not fit.
  function registerScript(script: ScriptRegistration): void {
    changing();
    try {
      host.registerScript(script);
    } catch (error) {
      if (!residentChunks.some((chunk) => chunk && chunk.length > 0)) throw error;
      for (let index = 0; index < RESIDENT_SCRIPTS; index++) {
        host.unregisterScript(residentId(index));
        residentChunks[index] = [];
      }
      host.registerScript(script);
    }
  }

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
      if (next.length >= LIMITS.MAX_BOOSTS) {
        problems.push(`Boost limit reached (${LIMITS.MAX_BOOSTS}); extra folders were skipped.`);
        break;
      }
      diskSnapshot.set(folder, { json: jsonText, css, js });
      next.push(boost);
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

  type PickAppliedEvent = { mode: "zap" | "style" | "copy"; boostId: string; ruleIndex?: number };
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

  // `before` is what is registered, so zaps made and then taken back during
  // this pick are not in it and their removal is held too.
  function onlyAddsZaps(boost: Boost): boolean {
    const before = appliedBoosts.get(boost.id);
    if (!before || pick?.mode !== "zap" || pick.boostId !== boost.id || !boost.enabled || settings.allOff) return false;
    return (
      changedFields(before, boost).every((field) => field === "zaps") &&
      before.zaps.every((zap) => boost.zaps.some((entry) => sameValue(entry, zap)))
    );
  }

  function applyBoost(
    boost: Boost,
    source: "internal" | "external" = "internal",
    changedFiles?: ("boost.json" | "styles.css" | "script.js")[],
  ): string[] {
    const errors: string[] = [];
    const signature = signatureFor(boost);
    if (appliedSignatures.get(boost.id) === signature) {
      // Back to what is registered, but the picker may still hide more.
      if (heldBoosts.has(boost.id)) sendZaps(boost.id);
      return errors;
    }
    if (pick) {
      // Registering anything reloads the picker's extension and cuts it off, so
      // new zaps wait for the pick to end. Any other change ends the pick.
      if (onlyAddsZaps(boost)) {
        heldBoosts.add(boost.id);
        sendZaps(boost.id);
        return errors;
      }
      endPick();
    }
    const active = boost.enabled && !settings.allOff;
    const nextCss = active ? generateCss(boost) : "";
    const nextJs = active ? generateJs(boost) : "";
    const prevCss = appliedCss.get(boost.id) ?? "";
    const prevJs = appliedJs.get(boost.id) ?? "";
    const matchesKey = JSON.stringify(boost.matches);
    try {
      if (nextCss) {
        if (registeredStyleMatches.get(boost.id) === matchesKey) {
          queueStyle(boost, nextCss);
        } else {
          dropStyle(boost.id);
          registerStyle(boost, nextCss);
          registeredStyleMatches.set(boost.id, matchesKey);
        }
      } else {
        removeStyle(boost.id);
      }
      if (nextJs) {
        // Registering the same script again would still reload the extension.
        const key = JSON.stringify([boost.matches, nextJs, boost.runAt, boost.world]);
        if (registeredScripts.get(boost.id) !== key) {
          registeredScripts.delete(boost.id);
          registerScript({
            id: scriptId(boost.id),
            matches: boost.matches,
            excludeMatches: [],
            code: nextJs,
            runAt: boost.runAt,
            world: boost.world,
            allFrames: false,
          });
          registeredScripts.set(boost.id, key);
        }
      } else {
        removeScript(boost.id);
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
      appliedBoosts.set(boost.id, boost);
      appliedJs.set(boost.id, nextJs);
      if (!applyingAll) syncPageScripts();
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

  function liveBoosts(): Boost[] {
    return settings.allOff ? [] : [...appliedBoosts.values()].filter((boost) => boost.enabled);
  }

  function patternsOf(list: Boost[]): string[] {
    return [...new Set(list.flatMap((boost) => boost.matches))].sort();
  }

  // Ardia takes at most 32 patterns a script, so a long list is split.
  function syncLayers(): void {
    const layered = liveBoosts().filter(
      (boost) => boost.zaps.length > 0 || boost.rules.some((rule) => rule.declarations.length > 0),
    );
    const matches = patternsOf(layered);
    const key = JSON.stringify(matches);
    if (key === layerKey) return;
    const count = Math.ceil(matches.length / MAX_SCRIPT_MATCHES);
    try {
      for (let index = 0; index < count; index++) {
        registerScript({
          id: `boosts-layers-${index}`,
          matches: matches.slice(index * MAX_SCRIPT_MATCHES, (index + 1) * MAX_SCRIPT_MATCHES),
          excludeMatches: [],
          code: LAYER_CODE,
          runAt: "document_start",
          world: "ISOLATED",
          allFrames: false,
        });
      }
      for (let index = count; index < layerCount; index++) {
        if (host.unregisterScript(`boosts-layers-${index}`)) changing();
      }
      layerCount = count;
      layerKey = key;
    } catch {
      // Zaps and rules still work on most sites; the next change tries again.
    }
  }

  function pickerScript(id: string, matches: string[]): ScriptRegistration {
    return { id, matches, excludeMatches: [], code: PICKER_CODE, runAt: "document_idle", world: "ISOLATED", allFrames: false };
  }

  // Only chunks whose patterns changed are touched.
  function syncResident(): void {
    const live = liveBoosts();
    const matches = patternsOf(live);
    // One slot stays free for a pick on a site these do not cover.
    const room = MAX_SCRIPTS - live.filter((boost) => boost.js.trim()).length - layerCount - 1;
    const count = Math.max(0, Math.min(RESIDENT_SCRIPTS, Math.ceil(matches.length / MAX_SCRIPT_MATCHES), room));
    for (let index = 0; index < RESIDENT_SCRIPTS; index++) {
      const chunk = index < count ? matches.slice(index * MAX_SCRIPT_MATCHES, (index + 1) * MAX_SCRIPT_MATCHES) : [];
      if (sameValue(residentChunks[index], chunk)) continue;
      try {
        if (chunk.length > 0) {
          changing();
          host.registerScript(pickerScript(residentId(index), chunk));
        } else if (host.unregisterScript(residentId(index))) {
          changing();
        }
        residentChunks[index] = chunk;
      } catch {
        // Best effort: a pick then registers its own picker and reloads.
        residentChunks[index] = undefined;
      }
    }
  }

  function syncPageScripts(): void {
    syncLayers();
    syncResident();
  }

  function applyAll(source: "internal" | "external" = "internal"): string[] {
    const errors: string[] = [];
    const live = new Set<string>();
    // Page scripts that cover several boosts are synced once, after all of them.
    applyingAll = true;
    for (const boost of boosts) {
      live.add(styleId(boost.id));
      live.add(scriptId(boost.id));
      errors.push(...applyBoost(boost, source));
    }
    applyingAll = false;
    // Forget boosts whose folders are gone, so they apply again if restored.
    const removed = [...appliedSignatures.keys()].filter((id) => !get(id));
    for (const id of removed) {
      appliedSignatures.delete(id);
      appliedCss.delete(id);
      appliedBoosts.delete(id);
      appliedJs.delete(id);
      dropStyle(id);
      registeredStyleMatches.delete(id);
      sentCss.delete(id);
      diskSnapshot.delete(id);
    }
    syncPageScripts();
    for (const site of [...appliedChromeSites]) {
      // A removed boost may have been the one tinting this site, so hand the
      // site to another boost that tints it, or clear it.
      const spec = fallbackSiteThemeSpec("", site);
      if (spec && removed.length === 0) continue;
      try {
        host.applyForSite(site, spec);
        if (!spec) appliedChromeSites.delete(site);
      } catch {
        // Tint cleanup is best-effort.
      }
    }
    try {
      const registrations = host.listRegistrations();
      for (const style of registrations.styles) {
        if (style.id.startsWith("boost-") && style.id.endsWith("-style") && !live.has(style.id)) {
          host.unregisterStyle(style.id);
        }
      }
      for (const script of registrations.scripts) {
        const orphan = script.id.startsWith("boost-") && script.id.endsWith("-script") && !live.has(script.id);
        // "boosts-zap-layer-" is what earlier versions called the layer script.
        if (orphan || script.id.startsWith("boosts-zap-layer-")) {
          host.unregisterScript(script.id);
          if (orphan) registeredScripts.delete(script.id.slice("boost-".length, -"-script".length));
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

  interface SyncResult {
    boost: Boost;
    changed: boolean;
    cssChanged: boolean;
    jsChanged: boolean;
    problem?: string;
  }

  function syncBoostFiles(boostId: string): Promise<SyncResult | null> {
    return enqueueFileOp(() => syncBoostFilesUnlocked(boostId));
  }

  async function syncBoostFilesUnlocked(boostId: string): Promise<SyncResult | null> {
    const existing = get(boostId);
    if (!existing) {
      await refreshUnlocked();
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
      await refreshUnlocked();
      return null;
    }
    const unchanged = { boost: existing, changed: false, cssChanged: false, jsChanged: false };
    const previous = diskSnapshot.get(boostId);
    if (previous && previous.json === jsonText && previous.css === css && previous.js === js) return unchanged;
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return { ...unchanged, problem: `${existing.name}: boost.json is not valid JSON. Fix the file, then try again.` };
    }
    const updated = sanitizeBoost(parsed, css, js, boostId);
    if (!updated) {
      return { ...unchanged, problem: `${existing.name}: boost.json has no valid site pattern. Fix the file, then try again.` };
    }
    const changedFiles: ("boost.json" | "styles.css" | "script.js")[] = [];
    if (!previous || previous.json !== jsonText) changedFiles.push("boost.json");
    if (!previous || previous.css !== css) changedFiles.push("styles.css");
    if (!previous || previous.js !== js) changedFiles.push("script.js");
    const prevCss = appliedCss.get(boostId) ?? "";
    const prevJs = appliedJs.get(boostId) ?? "";
    diskSnapshot.set(boostId, { json: jsonText, css, js });
    storeBoost(updated);
    applyBoost(updated, "external", changedFiles);
    notifyBoostsChanged();
    const active = updated.enabled && !settings.allOff;
    return {
      boost: updated,
      changed: true,
      cssChanged: prevCss !== (active ? generateCss(updated) : ""),
      jsChanged: prevJs !== (active ? generateJs(updated) : ""),
    };
  }

  function storeBoost(boost: Boost): void {
    const index = boosts.findIndex((entry) => entry.id === boost.id);
    if (index >= 0) boosts[index] = boost;
    else boosts.push(boost);
    boosts.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function init(): Promise<{ boosts: Boost[]; problems: string[] }> {
    const stored = await host.storageGet(SETTINGS_KEY);
    // Older versions also stored panel sizes, which Ardia now manages, and an
    // earlier form of the panel setting.
    const { sidebarWidth: _width, popGeom: _geom, panelStyle: _style, lastPlace: _place, ...current } = (stored && typeof stored === "object" ? stored : {}) as Settings &
      Record<string, unknown>;
    settings = current;
    // 0.1.31 had one such panel per window, under this name.
    if ((settings.panel as string) === "window") settings.panel = "tab";
    try {
      canWrapPage = keepsWrappedPage((await host.ardiaVersion?.()) ?? "");
    } catch {
      canWrapPage = false;
    }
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
    await closeStaleTabs();
    return { boosts: list(), problems: [...problems] };
  }

  function refresh(): Promise<Boost[]> {
    return enqueueFileOp(refreshUnlocked);
  }

  async function refreshUnlocked(): Promise<Boost[]> {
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

  // Saves a boost exactly as given. Use edit() to change one that exists.
  function upsert(boost: Boost): Promise<{ boost: Boost; errors: string[] }> {
    return enqueueFileOp(() => upsertUnlocked(boost));
  }

  async function upsertUnlocked(
    boost: Boost,
    record = true,
    merge?: string,
  ): Promise<{ boost: Boost; errors: string[] }> {
    const before = get(boost.id);
    const clean = sanitizeBoost(boost, boost.css, boost.js, boost.id);
    if (!clean) throw new Error("Boost has no valid site pattern.");
    clean.updatedAt = Date.now();
    await saveBoost(clean);
    storeBoost(clean);
    if (record) recordChange({ boostId: clean.id, before, after: get(clean.id) }, merge);
    const errors = applyBoost(clean);
    void syncSubWatches();
    notifyBoostsChanged();
    return { boost: clean, errors };
  }

  // The latest version of a boost, including edits made to its files outside
  // the panel. Throws rather than letting a save overwrite a file it can't read.
  async function latestFromDisk(boostId: string): Promise<Boost> {
    if (!get(boostId)) throw new Error("Boost not found.");
    const synced = await syncBoostFilesUnlocked(boostId);
    if (!synced) throw new Error("That boost no longer exists on disk.");
    if (synced.problem) throw new Error(synced.problem);
    return synced.boost;
  }

  // Changes an existing boost on top of whatever is on disk right now, so
  // edits made in another editor survive even with live watch off.
  function edit(
    boostId: string,
    change: Partial<Boost> | ((current: Boost) => Partial<Boost> | null),
    options: { merge?: string } = {},
  ): Promise<{ boost: Boost; errors: string[] }> {
    return enqueueFileOp(async () => {
      const current = await latestFromDisk(boostId);
      const patch = typeof change === "function" ? change(current) : change;
      if (!patch) return { boost: current, errors: [] };
      return upsertUnlocked({ ...current, ...patch, id: current.id }, true, options.merge);
    });
  }

  function remove(boostId: string): Promise<void> {
    return enqueueFileOp(async () => {
      // Undo must bring back what is on disk, not an older copy. A boost whose
      // files cannot be read is deleted without an undo step.
      let before: Boost | null = null;
      try {
        before = await latestFromDisk(boostId);
      } catch {
        // Nothing trustworthy to restore.
      }
      await removeUnlocked(boostId, before ? { boostId, before, after: null } : null);
    });
  }

  async function removeUnlocked(boostId: string, change: HistoryEntry | null): Promise<void> {
    if (pick) endPick();
    const boost = get(boostId);
    removeStyle(boostId);
    removeScript(boostId);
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
    appliedBoosts.delete(boostId);
    appliedJs.delete(boostId);
    syncPageScripts();
    diskSnapshot.delete(boostId);
    boosts = boosts.filter((entry) => entry.id !== boostId);
    void syncSubWatches();
    await host.remove(boostDir(boostId));
    if (change) recordChange(change);
    notifyBoostsChanged();
  }

  // ---------- undo and redo ----------

  let undoStack: HistoryEntry[] = [];
  let redoStack: HistoryEntry[] = [];

  // The entry a following edit with the same merge key may join.
  let mergeRun: { key: string; at: number; entry: HistoryEntry } | null = null;

  function recordChange(entry: HistoryEntry, merge?: string): void {
    if (entry.before && entry.after && changedFields(entry.before, entry.after).length === 0) return;
    const run = mergeRun;
    mergeRun = null;
    let next = entry;
    const top = undoStack.at(-1);
    if (
      merge &&
      run &&
      run.key === merge &&
      run.entry === top &&
      top.boostId === entry.boostId &&
      Date.now() - run.at <= MERGE_MS &&
      // An outside edit in between must not become part of this step.
      top.after &&
      entry.before &&
      changedFields(top.after, entry.before).length === 0
    ) {
      next = { boostId: entry.boostId, before: top.before, after: entry.after };
      undoStack = undoStack.slice(0, -1);
      redoStack = [];
      // Dragged back to where it started: nothing left to undo.
      if (next.before && next.after && changedFields(next.before, next.after).length === 0) return;
    }
    undoStack = [...undoStack, next].slice(-MAX_HISTORY);
    redoStack = [];
    if (merge) mergeRun = { key: merge, at: Date.now(), entry: next };
  }

  function clearHistory(): void {
    mergeRun = null;
    undoStack = [];
    redoStack = [];
  }

  // Moves one boost from `from` to `to`, touching only the fields that change
  // recorded. Returns false when those fields have since been edited elsewhere,
  // so stepping through history never overwrites newer work.
  async function applyStep(entry: HistoryEntry, from: Boost | null, to: Boost | null): Promise<boolean> {
    const { boostId } = entry;
    if (!from) {
      if (!to || get(boostId) || (await host.exists(boostDir(boostId)))) return false;
      await upsertUnlocked(to, false);
      return true;
    }
    if (!get(boostId)) return false;
    const current = await latestFromDisk(boostId);
    if (!to) {
      if (changedFields(from, current).length > 0) return false;
      const own = ["boost.json", "styles.css", "script.js"];
      const files = await host.readDir(boostDir(boostId));
      if (files.some((file) => !file.name.startsWith(".") && !own.includes(file.name))) return false;
      await removeUnlocked(boostId, null);
      return true;
    }
    const fields = changedFields(from, to);
    if (fields.some((field) => !sameValue(current[field], from[field]))) return false;
    const patch = Object.fromEntries(fields.map((field) => [field, to[field]])) as Partial<Boost>;
    await upsertUnlocked({ ...current, ...patch }, false);
    return true;
  }

  function step(direction: "undo" | "redo"): Promise<HistoryStep | null> {
    return enqueueFileOp(async () => {
      const undoing = direction === "undo";
      const entry = undoing ? undoStack.at(-1) : redoStack.at(-1);
      if (!entry) return null;
      mergeRun = null;
      const from = undoing ? entry.after : entry.before;
      const to = undoing ? entry.before : entry.after;
      const what = describeChange(entry);
      const boostName = (to ?? from)?.name ?? "";
      const saved = { undoStack, redoStack };
      // Moved first, so panels redrawn by the change already show the new state.
      if (undoing) {
        undoStack = undoStack.slice(0, -1);
        redoStack = [...redoStack, entry];
      } else {
        redoStack = redoStack.slice(0, -1);
        undoStack = [...undoStack, entry];
      }
      let applied: boolean;
      try {
        applied = await applyStep(entry, from, to);
      } catch (error) {
        // Nothing was changed, so the step can be tried again.
        ({ undoStack, redoStack } = saved);
        throw error;
      }
      if (!applied) {
        if (undoing) redoStack = saved.redoStack;
        else undoStack = saved.undoStack;
        throw new Error(`Could not ${direction} ${what} on ${boostName}: it was changed outside the panel since.`);
      }
      return {
        boostId: entry.boostId,
        boostName,
        what,
        exists: to !== null,
        needsReload: (from?.js ?? "") !== (to?.js ?? ""),
      };
    });
  }

  function duplicate(boostId: string): Promise<Boost> {
    return enqueueFileOp(async () => {
      const source = await latestFromDisk(boostId);
      const taken = new Set(boosts.map((entry) => entry.id));
      const result = await upsertUnlocked({
        ...source,
        id: makeBoostId(source.name, taken, Math.random().toString(36).slice(2, 6)),
        name: `${source.name} copy`.slice(0, LIMITS.MAX_NAME_CHARS),
        createdAt: Date.now(),
      });
      return result.boost;
    });
  }

  async function resetEdits(boostId: string): Promise<Boost> {
    return (await edit(boostId, resetBoostEdits)).boost;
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
    return (await edit(primary.id, (current) => ({ enabled: !current.enabled }))).boost;
  }

  async function setAllOff(allOff: boolean): Promise<void> {
    settings = { ...settings, allOff };
    await host.storageSet(SETTINGS_KEY, settings);
    applyAll();
    notifyBoostsChanged();
  }

  function sidebarSide(): "left" | "right" {
    return settings.sidebarSide === "left" ? "left" : "right";
  }

  // Returns false when an open panel could not be moved; the old side is kept.
  function setSidebarSide(side: "left" | "right", windowId?: string): Promise<boolean> {
    return panelAction(() =>
      withSetting("sidebarSide", side, async () => {
        if (nativeDock && !(await mountDockUnlocked(side))) return false;
        // Tabs' own panels read the side when they draw, so nothing moves here.
        const wKey = resolveWindowKey(windowId);
        const existing = windowPanels.get(wKey);
        if (!existing || existing.popped || existing.side === side) return true;
        const targetTab = host.listTabs().find((t) => t.id === existing.targetTabId) ?? resolveTargetTab(wKey);
        return !targetTab || openSplitPanelUnlocked(wKey, targetTab, side);
      }),
    );
  }

  function panelWidth(): number {
    const width = settings.panelWidth;
    if (typeof width !== "number" || !Number.isFinite(width)) return PANEL_WIDTH.fallback;
    return Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, Math.round(width)));
  }

  async function setPanelWidth(width: number): Promise<void> {
    settings = { ...settings, panelWidth: width };
    settings.panelWidth = panelWidth();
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

  function setDir(nextDir: string): Promise<void> {
    return enqueueFileOp(() => setDirUnlocked(nextDir));
  }

  async function setDirUnlocked(nextDir: string): Promise<void> {
    const clean = nextDir.trim().replace(/\/$/, "");
    if (!clean) throw new Error("Folder path is empty.");
    await host.mkdir(clean);
    await host.readDir(clean);
    settings = { ...settings, dir: clean };
    await host.storageSet(SETTINGS_KEY, settings);
    dir = clean;
    diskSnapshot.clear();
    clearHistory();
    for (const id of [...pendingStyles.keys()]) dropStyle(id);
    appliedSignatures.clear();
    registeredStyleMatches.clear();
    appliedCss.clear();
    appliedBoosts.clear();
    appliedJs.clear();
    await loadAll();
    applyAll();
    await startWatching();
    notifyBoostsChanged();
  }

  function resetDir(): Promise<void> {
    return enqueueFileOp(resetDirUnlocked);
  }

  async function resetDirUnlocked(): Promise<void> {
    settings = { ...settings, dir: undefined };
    await host.storageSet(SETTINGS_KEY, settings);
    dir = defaultDir();
    await host.mkdir(dir);
    diskSnapshot.clear();
    clearHistory();
    for (const id of [...pendingStyles.keys()]) dropStyle(id);
    appliedSignatures.clear();
    registeredStyleMatches.clear();
    appliedCss.clear();
    appliedBoosts.clear();
    appliedJs.clear();
    await loadAll();
    applyAll();
    await startWatching();
    notifyBoostsChanged();
  }

  async function addZap(boostId: string, zap: Zap): Promise<Boost> {
    if (!validSelector(zap.selector)) throw new Error("That element cannot be zapped.");
    const result = await edit(boostId, (current) => {
      if (current.zaps.some((entry) => sameZap(entry, zap))) return null;
      if (current.zaps.length >= LIMITS.MAX_ZAPS) throw new Error(`A boost can hold ${LIMITS.MAX_ZAPS} zaps. Restore one first.`);
      if (pick?.mode === "zap" && pick.boostId === boostId) pick.added.push(zap);
      return { zaps: [...current.zaps, zap] };
    });
    return result.boost;
  }

  // Tells the picker which elements to hide while the boost's style waits.
  // `added` counts this pick's zaps that are still there.
  function sendZaps(boostId: string, restored?: string): void {
    if (pick?.mode !== "zap" || pick.boostId !== boostId) return;
    const boost = get(boostId);
    if (!boost) return;
    const added = pick.added.filter((zap) => boost.zaps.some((entry) => sameZap(entry, zap))).length;
    const payload = { mode: "zap", boostId, selectors: boost.zaps.map(zapSelector), added };
    host.broadcast(TOPIC_PICK_APPLIED, restored === undefined ? payload : { ...payload, restored });
  }

  // Takes back the newest zap made in this pick. It was never registered, so
  // removing it is held like adding it was.
  async function unpick(): Promise<Zap | null> {
    const current = pendingPick();
    if (current?.mode !== "zap") return null;
    let removed: Zap | null = null;
    await edit(current.boostId, (boost) => {
      let zap = current.added.pop();
      // Ones already restored from the panel are passed over.
      while (zap && !boost.zaps.some((entry) => sameZap(entry, zap!))) zap = current.added.pop();
      if (!zap) return null;
      removed = zap;
      return { zaps: boost.zaps.filter((entry) => !sameZap(entry, zap!)) };
    });
    const zap = removed as Zap | null;
    if (zap) sendZaps(current.boostId, zap.label);
    return zap;
  }

  const zapChecks = new Map<string, { selectors: string[]; done: (counts: Record<string, number> | null) => void }>();
  let nextRequest = 0;

  // How many elements each of a boost's zaps matches on an open page, or null
  // when no page script there can say.
  function checkZaps(boostId: string, url: string): Promise<Record<string, number> | null> {
    const boost = get(boostId);
    if (!boost) return Promise.resolve(null);
    const selectors = [...new Set(boost.zaps.map(zapSelector))];
    if (selectors.length === 0) return Promise.resolve({});
    const request = `${sessionId}-z${++nextRequest}`;
    return new Promise((resolve) => {
      const done = (counts: Record<string, number> | null) => {
        clearTimeout(timer);
        zapChecks.delete(request);
        resolve(counts);
      };
      const timer = setTimeout(() => done(null), ZAP_CHECK_MS);
      zapChecks.set(request, { selectors, done });
      host.broadcast(TOPIC_ZAP_CHECK, { request, url, selectors });
    });
  }

  function zapCounts(payload: { request?: string; counts?: Record<string, unknown> }): void {
    const check = zapChecks.get(payload.request ?? "");
    if (!check) return;
    check.done(Object.fromEntries(check.selectors.map((selector) => [selector, Number(payload.counts?.[selector]) || 0])));
  }

  // Adds a rule, or fills in the one that already covers the selector. Styles
  // the user set there win over captured ones.
  async function addRule(boostId: string, rule: Rule): Promise<{ boost: Boost; index: number }> {
    const { boost } = await edit(boostId, (current) => {
      const existing = current.rules.find((entry) => entry.selector === rule.selector);
      if (existing) {
        if (rule.declarations.length === 0) return null;
        const declarations = existing.declarations.reduce(upsertDeclaration, rule.declarations);
        return { rules: current.rules.map((entry) => (entry === existing ? { ...entry, declarations } : entry)) };
      }
      if (current.rules.length >= LIMITS.MAX_RULES) throw new Error(`A boost can hold ${LIMITS.MAX_RULES} rules. Delete one first.`);
      return { rules: [...current.rules, rule] };
    });
    return { boost, index: boost.rules.findIndex((entry) => entry.selector === rule.selector) };
  }

  // The pending pick lives in the engine so picks started from the panel and
  // from commands take the same path.
  interface PendingPick {
    boostId: string;
    mode: "zap" | "style" | "copy";
    at: number;
    windowId?: string;
    tabId: string;
    url: string;
    // Zaps made during this pick, oldest first.
    added: Zap[];
    // The page script told to start.
    page?: string;
  }
  let probe: { request: string; done: (answered: boolean) => void } | null = null;
  let pick: PendingPick | null = null;
  let pickerRegistered = false;
  let pickExpireTimer: ReturnType<typeof setTimeout> | null = null;
  let pickReadyTimer: ReturnType<typeof setTimeout> | null = null;
  const heldBoosts = new Set<string>();

  // Resolves once Ardia has loaded what is registered now, or after a limit.
  function scriptsReady(): Promise<void> {
    if (!host.onScriptsReady) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off?.();
        resolve();
      };
      const timer = setTimeout(done, SCRIPTS_READY_MS);
      const off = host.onScriptsReady?.(done);
    });
  }

  function clearReadyTimer(): void {
    if (pickReadyTimer) clearTimeout(pickReadyTimer);
    pickReadyTimer = null;
  }

  // Reloads the tab once more if the picker did not load, then gives up aloud.
  function awaitPicker(current: PendingPick, tabId: string, site: string, retry: boolean): void {
    clearReadyTimer();
    pickReadyTimer = setTimeout(() => {
      pickReadyTimer = null;
      if (pick !== current) return;
      if (retry) {
        awaitPicker(current, tabId, site, false);
        void host.reloadTab(tabId).catch(() => {});
        return;
      }
      endPick();
      void host.notify("Boosts", `The element picker did not load on ${site}. Reload the page, then try again.`).catch(() => {});
    }, PICKER_READY_MS);
  }

  // Only the page named in `to` starts, so pickers in other tabs stay idle.
  function startPage(current: PendingPick, url: string, to?: string): void {
    clearReadyTimer();
    current.page = to;
    host.broadcast(TOPIC_PICK_START, { mode: current.mode, url, to });
    sendZaps(current.boostId);
  }

  // A page script has loaded. It is started only if it is the visible page of
  // the tab being picked in.
  function pickerReady(ready?: { id?: string; href?: string; visible?: boolean }): void {
    const current = pendingPick();
    if (!current) return;
    const url = host.listTabs().find((tab) => tab.id === current.tabId)?.url ?? current.url;
    if (ready) {
      if (!ready.id || ready.id === current.page || ready.visible === false) return;
      if (typeof ready.href !== "string" || !samePage(url, ready.href)) return;
    }
    startPage(current, ready?.href ?? url, ready?.id);
    probe?.done(true);
  }

  // A resident picker answered that it is on the tab's page.
  function pickerAlive(answer: { request?: string; id?: string }): void {
    const current = pendingPick();
    if (!current || !probe || answer.request !== probe.request || !answer.id) return;
    startPage(current, current.url, answer.id);
    probe.done(true);
  }

  // Asks whether an idle picker is already running on the tab's page.
  function probePicker(current: PendingPick): Promise<boolean> {
    const request = `${sessionId}-p${++nextRequest}`;
    return new Promise((resolve) => {
      const done = (answered: boolean) => {
        clearTimeout(timer);
        probe = null;
        resolve(answered);
      };
      const timer = setTimeout(() => done(false), PROBE_MS);
      probe = { request, done };
      // Nothing connected means nothing to wait for.
      if (host.broadcast(TOPIC_PICK_PROBE, { request, url: current.url }) === 0) done(false);
    });
  }

  function endPick(): void {
    stopPick();
    notifyPickDone();
  }

  function pendingPick(): PendingPick | null {
    if (pick && Date.now() - pick.at > PICK_TIMEOUT_MS) stopPick();
    return pick;
  }

  async function startPick(
    boostId: string,
    mode: "zap" | "style" | "copy",
    windowId?: string,
    tabId?: string,
  ): Promise<{ tabId: string; host: string; reloaded: boolean }> {
    const boost = get(boostId);
    if (!boost) throw new Error("Boost not found.");
    const tab = tabId === undefined ? resolveTargetTab(windowId) : tabById(tabId);
    if (!tab || !isWebUrl(tab.url)) throw new Error("Open the website in the active tab first.");
    if (boostsForUrl([boost], tab.url).length === 0) {
      throw new Error(`${boost.name} does not run on ${hostOf(tab.url)}. Open one of its pages first.`);
    }
    if (settings.allOff) throw new Error("All boosts are off. Turn them on first.");
    if (!boost.enabled) throw new Error(`${boost.name} is off. Turn it on first.`);
    // A waiting style sent mid-pick would cut the picker off.
    const waited = flushStyles();
    const flushed = stopPick() || waited;
    const current: PendingPick = {
      boostId,
      mode,
      at: Date.now(),
      windowId: windowId ?? tab.windowId,
      tabId: tab.id,
      url: tab.url,
      added: [],
    };
    const started = { tabId: tab.id, host: hostOf(tab.url), reloaded: false };
    pick = current;
    if (pickExpireTimer) clearTimeout(pickExpireTimer);
    pickExpireTimer = setTimeout(() => {
      pickExpireTimer = null;
      endPick();
    }, PICK_TIMEOUT_MS);
    // Picking happens on the page, so a pop-out's tab has to be showing.
    if (tabId !== undefined && !tab.active) await showTab(tabId);
    if (pick !== current) return started;
    // A resident script covering the boost needs no registration of its own,
    // and adding then removing one would cut every resident off.
    const resident = boost.matches.every((pattern) => residentChunks.some((chunk) => chunk?.includes(pattern)));
    // A flush just reloaded the extension, so no open page has a live script.
    if (resident && !flushed && (await probePicker(current))) return started;
    if (pick !== current) return started;
    if (!resident) {
      changing();
      host.registerScript(pickerScript(PICKER_ID, [...boost.matches]));
      pickerRegistered = true;
    }
    await loading;
    if (pick !== current) return started;
    // It may have loaded and started while Ardia was settling.
    if (current.page) return started;
    awaitPicker(current, tab.id, started.host, true);
    try {
      await host.reloadTab(tab.id);
    } catch (error) {
      stopPick();
      throw error;
    }
    return { ...started, reloaded: true };
  }

  // True when waiting styles had to be sent.
  function stopPick(): boolean {
    const running = pick !== null || pickerRegistered;
    pick = null;
    probe?.done(false);
    if (pickExpireTimer) {
      clearTimeout(pickExpireTimer);
      pickExpireTimer = null;
    }
    clearReadyTimer();
    if (running) {
      try {
        host.broadcast(TOPIC_PICK_STOP, {});
      } catch {
        // The picker also stops by itself once its extension reloads.
      }
    }
    // Only this pick's own script goes; resident ones stay for the next pick.
    if (pickerRegistered) {
      pickerRegistered = false;
      try {
        if (host.unregisterScript(PICKER_ID)) changing();
      } catch {
        // Picker may already be gone.
      }
    }
    const held = [...heldBoosts];
    heldBoosts.clear();
    for (const id of held) {
      const boost = get(id);
      if (boost) applyBoost(boost);
    }
    // The page keeps zaps hidden only until the boost's own style arrives.
    return flushStyles();
  }

  // Sync a boost's files from disk and apply styles live without reloading
  // the page. Only reloads matching tabs when reloadTabs is true (e.g. JS edits).
  async function reloadBoost(
    boostId: string,
    options: { reloadTabs?: boolean } = {},
  ): Promise<{ boost: Boost; tabs: number; cssChanged: boolean; jsChanged: boolean }> {
    const synced = await syncBoostFiles(boostId);
    if (!synced) throw new Error("That boost no longer exists on disk.");
    if (synced.problem) throw new Error(synced.problem);
    flushStyles();
    const tabs = options.reloadTabs === false ? 0 : await reloadMatching(synced.boost);
    return { boost: synced.boost, tabs, cssChanged: synced.cssChanged, jsChanged: synced.jsChanged };
  }

  async function syncBoost(boostId: string): Promise<SyncResult> {
    const synced = await syncBoostFiles(boostId);
    if (!synced) throw new Error("That boost no longer exists on disk.");
    if (synced.problem) throw new Error(synced.problem);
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

  return {
    init,
    refresh,
    list,
    get,
    upsert,
    edit,
    remove,
    duplicate,
    resetEdits,
    newBoostForUrl,
    toggleForUrl,
    setAllOff,
    sidebarSide,
    setSidebarSide,
    panelStyle,
    setPanelStyle,
    canWrapPage: () => canWrapPage,
    panelWidth,
    setPanelWidth,
    undo: () => step("undo"),
    redo: () => step("redo"),
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    watchMode: isWatchMode,
    setWatchMode,
    setWatchedBoost,
    lastLiveUpdate: () => lastUpdate,
    setDir,
    resetDir,
    addZap,
    unpick,
    checkZaps,
    zapCounts,
    flushStyles,
    addRule,
    startPick,
    stopPick,
    endPick,
    pickerReady,
    pickerAlive,
    sendZaps,
    pendingPick,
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
    isMountLive: (mountId: number) =>
      liveMounts.has(mountId) || openingMounts.has(mountId) || nativeDock?.mountId === mountId,
    openPanel,
    closePanel,
    togglePanel,
    syncWindowPanels,
    closeStaleTabs,
    lastPanelError: () => panelError,
    resolveTargetTab,
    tabById,
    commandTarget,
    openWindowIds: () => [...new Set([...windowPanels.values()].map((entry) => entry.windowId))],
    popOut,
    dockBack,
    isPopped,
    panelOpen: isPanelOpen,
    dir: () => dir,
    defaultDir,
    settings: () => ({ ...settings }),
    problems: () => [...problems],
    boostDir,
  };
}

export type Engine = ReturnType<typeof createEngine>;
