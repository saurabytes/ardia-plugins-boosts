// Boosts panel: site card, boost library, and the CSS-first editor.
// Renders in the dock, or popped out as a floating card in the
// content.overlay slot. Boosts are plain files on disk (boost.json +
// styles.css + script.js); every control writes through the engine, and
// external file edits flow back in through the folder watch + a poll.

import type { ViewContext } from "ardia/ui";
import { Favicon, LiquidGlass, Modal, NativeSlot, TextInput } from "ardia/widgets";
import { active, activeChanged, list, updated } from "ardia/tabs";
import { message } from "ardia/extensions";
import { readText, writeText } from "ardia/clipboard";
import {
  CSS_PRESETS,
  FONTS,
  LIMITS,
  TINTS,
  applyPreset,
  boostsForUrl,
  fontSizeDeclaration,
  hasPreset,
  hostOf,
  isSubdomainPattern,
  isWebUrl,
  patternHost,
  primaryBoostForUrl,
  removePreset,
  shuffleBoost,
  upsertDeclaration,
  validatePattern,
  validDeclaration,
  withSubdomains,
  type Boost,
  type Rule,
  type TextCase,
} from "./boosts.ts";
import { engine, realHost } from "./instance.ts";
import { TOPIC_PICK_DONE } from "./picker.ts";

type TabLike = { id: string; windowId?: string; url: string; title: string; favicon?: string | null; loading?: boolean; active?: boolean; lastActiveAt?: number };
type Status = { text: string; kind: "ok" | "error" | "info" };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

// ---------- primitives ----------

function Btn(props: {
  label: string;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  active?: boolean;
  quiet?: boolean;
}) {
  const base = "px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap";
  const tone = props.primary || props.active
    ? "bg-accent text-accent-foreground border-accent"
    : props.danger
      ? "bg-transparent text-danger border-transparent hover:bg-surface-hover"
      : props.quiet
        ? "bg-transparent text-muted border-transparent hover:bg-surface-hover hover:text-foreground"
        : "bg-surface text-foreground border-border hover:bg-surface-hover";
  return (
    <div class={`${base} ${tone}`} onClick={props.onClick}>
      {props.label}
    </div>
  );
}

function Switch(props: { on: boolean; onClick: () => void }) {
  return (
    <div
      class={`w-9 h-5 rounded-full cursor-pointer shrink-0 flex flex-row items-center px-0.5 border ${
        props.on ? "bg-accent border-accent justify-end" : "bg-surface-hover border-border justify-start"
      }`}
      onClick={props.onClick}
    >
      <div class={`size-4 rounded-full ${props.on ? "bg-accent-foreground" : "bg-foreground"}`} />
    </div>
  );
}

function SwitchRow(props: { label: string; hint?: string; on: boolean; onClick: () => void }) {
  return (
    <div class="flex flex-row items-center gap-2 py-0.5">
      <div class="flex flex-col flex-1 min-w-0">
        <div class="text-xs text-foreground">{props.label}</div>
        {props.hint ? <div class="text-xs text-muted truncate">{props.hint}</div> : null}
      </div>
      <Switch on={props.on} onClick={props.onClick} />
    </div>
  );
}

function Segmented(props: { options: { value: string; label: string }[]; value: string; onPick: (value: string) => void }) {
  return (
    <div class="flex flex-row rounded-lg border border-border bg-background p-0.5 gap-0.5">
      {props.options.map((option) => (
        <div
          key={option.value}
          class={`flex-1 text-center px-2 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
            props.value === option.value ? "bg-accent text-accent-foreground font-medium" : "text-muted hover:text-foreground"
          }`}
          onClick={() => props.onPick(option.value)}
        >
          {option.label}
        </div>
      ))}
    </div>
  );
}

function StepperRow(props: { label: string; display: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <div class="flex flex-row items-center gap-2 py-0.5">
      <div class="text-xs text-foreground flex-1">{props.label}</div>
      <div class="flex flex-row items-center rounded-lg border border-border bg-background">
        <div class="px-2.5 py-1 text-xs cursor-pointer text-muted hover:text-foreground" onClick={props.onMinus}>
          −
        </div>
        <div class="text-xs font-medium w-14 text-center">{props.display}</div>
        <div class="px-2.5 py-1 text-xs cursor-pointer text-muted hover:text-foreground" onClick={props.onPlus}>
          +
        </div>
      </div>
    </div>
  );
}

function Badge(props: { label: string }) {
  return <div class="px-1.5 py-0.5 rounded-full bg-background border border-border text-muted text-xs whitespace-nowrap">{props.label}</div>;
}

function SectionTitle(props: { title: string; hint?: string }) {
  return (
    <div class="flex flex-row items-baseline gap-2 px-0.5 w-full">
      <div class="text-xs font-semibold text-muted uppercase whitespace-nowrap">{props.title}</div>
      {props.hint ? <div class="text-xs text-muted truncate">{props.hint}</div> : null}
    </div>
  );
}

function SubHeader(props: { title: string; hint?: string }) {
  return (
    <div class="flex flex-row items-baseline gap-2">
      <div class="text-xs font-semibold text-foreground">{props.title}</div>
      {props.hint ? <div class="text-xs text-muted truncate">{props.hint}</div> : null}
    </div>
  );
}

function Divider() {
  return <div class="border-t border-border" />;
}

function Card(props: { children?: unknown }) {
  return <div class="flex flex-col gap-3 w-full rounded-xl border border-border bg-surface px-3 py-3">{props.children as never}</div>;
}

function Disclosure(props: { title: string; hint?: string; open: boolean; onToggle: () => void; children?: unknown }) {
  return (
    <div class="flex flex-col gap-2 w-full">
      <div class="flex flex-row items-center gap-2 cursor-pointer" onClick={props.onToggle}>
        <div class="text-xs text-muted w-3">{props.open ? "▾" : "▸"}</div>
        <div class="flex-1 min-w-0">
          <SubHeader title={props.title} hint={props.hint} />
        </div>
      </div>
      {props.open ? <div class="flex flex-col gap-2 w-full">{props.children as never}</div> : null}
    </div>
  );
}

// ---------- panel ----------

const DEFAULT_GEOM = { x: 12, y: 12, w: 384, h: 600 };

export default function BoostsPanel(
  props: { windowId?: string; popped?: boolean; mountId?: number },
  cx: ViewContext<{ windowId?: string; popped?: boolean; mountId?: number }>,
) {
  const windowId = typeof props.windowId === "string" && props.windowId ? props.windowId : undefined;
  const popped = props.popped === true;
  const mountId = typeof props.mountId === "number" ? props.mountId : undefined;
  const [dismissed, setDismissed] = cx.useState<boolean>(false);
  const [boosts, setBoosts] = cx.useState<Boost[]>(() => engine.list());
  const boostsRef = cx.useRef<Boost[]>(boosts);
  boostsRef.current = boosts;
  // The open page: when mounted for a specific window, follow that window's
  // own active tab so multiple windows can inspect different websites at once.
  const diagRef = cx.useRef<{ activeUrl: string; tabs: number }>({ activeUrl: "", tabs: -1 });
  const detectTab = (): TabLike | null => {
    const direct = active() as TabLike | null;
    if (direct && (!windowId || windowId === "__default__" || direct.windowId === windowId)) {
      diagRef.current = { activeUrl: direct.url ?? "", tabs: -1 };
      return direct;
    }
    const all = ((list() as TabLike[]) ?? []).filter((entry) => entry && entry.url);
    if (windowId && windowId !== "__default__") {
      const inWindow = all.filter((entry) => entry.windowId === windowId);
      const activeInWindow = inWindow.find((entry) => entry.active);
      if (activeInWindow) {
        diagRef.current = { activeUrl: activeInWindow.url ?? "", tabs: -1 };
        return activeInWindow;
      }
      if (inWindow.length > 0) {
        inWindow.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
        diagRef.current = { activeUrl: inWindow[0].url ?? "", tabs: -1 };
        return inWindow[0];
      }
    }
    diagRef.current = { activeUrl: "", tabs: all.length };
    const actives = all.filter((entry) => entry.active);
    const pool = actives.length > 0 ? actives : all;
    pool.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
    return pool[0] ?? null;
  };
  const tabRenderKey = (entry: TabLike | null, currentBoosts: Boost[]): string => {
    if (!entry) return "";
    if (!isWebUrl(entry.url)) return `${entry.id}|nonweb|${entry.url}`;
    const host = hostOf(entry.url);
    const matched = boostsForUrl(currentBoosts, entry.url)
      .map((b) => b.id)
      .join(",");
    return `${entry.id}|${host}|${matched}`;
  };
  const [tab, setTabState] = cx.useState<TabLike | null>(() => detectTab());
  const tabRef = cx.useRef<TabLike | null>(tab);
  const tabKeyRef = cx.useRef<string>(tabRenderKey(tab, boosts));
  const [diag, setDiagState] = cx.useState<string>(() =>
    tab && isWebUrl(tab.url)
      ? ""
      : diagRef.current.tabs >= 0
        ? `active tab: none reported · ${diagRef.current.tabs} tabs seen`
        : `active tab: ${diagRef.current.activeUrl || "(empty URL)"}`,
  );
  const diagStrRef = cx.useRef<string>(diag);
  const setDiagIfChanged = (next: string) => {
    if (diagStrRef.current === next) return;
    diagStrRef.current = next;
    setDiagState(next);
  };
  const setTabIfChanged = (next: TabLike | null, currentBoosts: Boost[] = boostsRef.current) => {
    // Always keep tabRef fresh so actions (e.g. "Boost this site") use the
    // exact current URL, but skip React/GPUI re-renders on same-host SPA route
    // or title changes where the panel's site host & matching boosts are identical.
    tabRef.current = next;
    const nextDiag =
      next && isWebUrl(next.url)
        ? ""
        : diagRef.current.tabs >= 0
          ? `active tab: none reported · ${diagRef.current.tabs} tabs seen`
          : `active tab: ${diagRef.current.activeUrl || "(empty URL)"}`;
    setDiagIfChanged(nextDiag);
    const nextKey = tabRenderKey(next, currentBoosts);
    if (nextKey === tabKeyRef.current) return;
    tabKeyRef.current = nextKey;
    setTabState(next);
  };
  const [selectedId, setSelectedId] = cx.useState<string>("");
  const [selectedRule, setSelectedRule] = cx.useState<number>(-1);
  const [search, setSearch] = cx.useState<string>("");
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const [importNote, setImportNote] = cx.useState<Status | null>(null);
  const [picking, setPickingState] = cx.useState<"zap" | "style" | "copy" | null>(null);
  const pickingRef = cx.useRef<"zap" | "style" | "copy" | null>(picking);
  const setPicking = (next: "zap" | "style" | "copy" | null) => {
    if (pickingRef.current === next) return;
    pickingRef.current = next;
    setPickingState(next);
  };
  const [confirmDelete, setConfirmDelete] = cx.useState<boolean>(false);
  const [nameDraft, setNameDraft] = cx.useState<string>("");
  const [patternDraft, setPatternDraft] = cx.useState<string>("");
  const [hexDraft, setHexDraft] = cx.useState<string>("");
  const [declDraft, setDeclDraft] = cx.useState<string>("");
  const [dirDraft, setDirDraft] = cx.useState<string>("");
  const [listOpen, setListOpen] = cx.useState<boolean>(false);
  const [editorOpen, setEditorOpen] = cx.useState<boolean>(false);
  const [openSection, setOpenSection] = cx.useState<"color" | "type" | "zap" | "rules" | "css" | "js" | "none">("color");
  const [sidebarWidth, setSidebarWidthState] = cx.useState<number>(() => engine.sidebarWidth());
  const sidebarWidthRef = cx.useRef<number>(sidebarWidth);
  const setSidebarWidth = (next: number) => {
    sidebarWidthRef.current = next;
    setSidebarWidthState(next);
  };
  const [sidebarSide, setSidebarSideState] = cx.useState<"left" | "right">(() => engine.sidebarSide());
  const resizeRef = cx.useRef<{ sx: number; w0: number; side: "left" | "right"; startedAt: number } | null>(null);
  const [resizing, setResizing] = cx.useState<boolean>(false);
  const initGeom = (): { x: number; y: number; w: number; h: number } => {
    const saved = engine.settings().popGeom;
    if (
      saved &&
      Number.isFinite(saved.x) &&
      Number.isFinite(saved.y) &&
      Number.isFinite(saved.w) &&
      Number.isFinite(saved.h) &&
      saved.x >= 0 &&
      saved.x <= 2000 &&
      saved.y >= 0 &&
      saved.y <= 1200
    ) {
      return {
        x: Math.round(saved.x),
        y: Math.round(saved.y),
        w: Math.min(720, Math.max(300, Math.round(saved.w))),
        h: Math.min(1000, Math.max(320, Math.round(saved.h))),
      };
    }
    return { ...DEFAULT_GEOM };
  };
  const [geom, setGeomState] = cx.useState<{ x: number; y: number; w: number; h: number }>(initGeom);
  const geomRef = cx.useRef<{ x: number; y: number; w: number; h: number }>(geom);
  const setGeom = (next: { x: number; y: number; w: number; h: number }) => {
    geomRef.current = next;
    setGeomState(next);
  };
  const dragRef = cx.useRef<{
    mode: "move" | "resize" | "resize-e" | "resize-s";
    sx: number;
    sy: number;
    x0: number;
    y0: number;
    w0: number;
    h0: number;
    active: boolean;
    startedAt: number;
  } | null>(null);
  const [dragging, setDragging] = cx.useState<boolean>(false);
  const wired = cx.useRef<boolean>(false);
  const wiringGen = cx.useRef<number>(0);
  const lastTick = cx.useRef<number>(0);
  const intervalId = cx.useRef<ReturnType<typeof setInterval> | null>(null);
  const watchIntervalId = cx.useRef<ReturnType<typeof setInterval> | null>(null);
  const statusTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pickAppliedOffRef = cx.useRef<(() => void) | null>(null);
  const boostsChangedOffRef = cx.useRef<(() => void) | null>(null);
  const boostsJson = cx.useRef<string>(JSON.stringify(boosts));
  const selectedRef = cx.useRef<string>("");
  const watchedIdRef = cx.useRef<string | null>(null);
  const lastLiveAtRef = cx.useRef<number>(0);
  const watchBusyRef = cx.useRef<boolean>(false);
  const autoKeyRef = cx.useRef<string>("");
  const [watchMode, setWatchModeState] = cx.useState<boolean>(() => engine.watchMode());

  const selected = boosts.find((boost) => boost.id === selectedId) ?? null;
  const tabHost = tab && isWebUrl(tab.url) ? hostOf(tab.url) : "";
  const siteBoosts = tab && isWebUrl(tab.url) ? boostsForUrl(boosts, tab.url) : [];
  const activeSiteBoost = (selected && siteBoosts.some((b) => b.id === selected.id) ? selected : siteBoosts[0]) ?? null;
  const activeWatchBoost = activeSiteBoost ?? selected ?? null;
  const allOff = engine.settings().allOff === true;
  const onCount = boosts.filter((boost) => boost.enabled).length;
  watchedIdRef.current = activeWatchBoost?.id ?? null;
  if (windowId || popped) {
    engine.setWatchedBoost(!dismissed && watchMode ? watchedIdRef.current : null, windowId);
  }

  const cleanupTimers = () => {
    wiringGen.current += 1;
    if (intervalId.current) {
      clearInterval(intervalId.current);
      intervalId.current = null;
    }
    if (watchIntervalId.current) {
      clearInterval(watchIntervalId.current);
      watchIntervalId.current = null;
    }
    if (statusTimer.current) {
      clearTimeout(statusTimer.current);
      statusTimer.current = null;
    }
    if (autoTimer.current) {
      clearTimeout(autoTimer.current);
      autoTimer.current = null;
    }
    if (pickAppliedOffRef.current) {
      pickAppliedOffRef.current();
      pickAppliedOffRef.current = null;
    }
    if (boostsChangedOffRef.current) {
      boostsChangedOffRef.current();
      boostsChangedOffRef.current = null;
    }
  };

  const say = (text: string, kind: Status["kind"] = "ok") => {
    setStatus({ text, kind });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus({ text: "", kind: "info" }), kind === "error" ? 9000 : 5000);
  };

  const syncDraftsKeepRule = (boost: Boost | null) => {
    setNameDraft(boost?.name ?? "");
    setPatternDraft(boost?.matches[0] ?? "");
    setHexDraft(boost?.tint ?? "");
  };

  const syncDrafts = (boost: Boost | null) => {
    syncDraftsKeepRule(boost);
    setDeclDraft("");
    setSelectedRule(-1);
  };

  const selectBoost = (boost: Boost | null) => {
    selectedRef.current = boost?.id ?? "";
    setSelectedId(boost?.id ?? "");
    syncDrafts(boost);
  };

  const refreshList = (list: Boost[], keepSelection = true) => {
    const serialized = JSON.stringify(list);
    boostsRef.current = list;
    if (serialized !== boostsJson.current) {
      boostsJson.current = serialized;
      setBoosts(list);
    }
    const currentTab = detectTab();
    setTabIfChanged(currentTab, list);
    const pending = engine.pendingPick();
    setPicking(pending ? pending.mode : null);
    if (!keepSelection || !list.some((boost) => boost.id === selectedRef.current)) {
      const primary = currentTab && isWebUrl(currentTab.url) ? primaryBoostForUrl(list, currentTab.url) : null;
      selectBoost(primary ?? list[0] ?? null);
    }
  };

  const commit = async (boost: Boost, success?: string) => {
    try {
      const result = await engine.upsert(boost);
      refreshList(engine.list());
      selectedRef.current = result.boost.id;
      setSelectedId(result.boost.id);
      syncDraftsKeepRule(result.boost);
      if (result.errors.length > 0) say(result.errors[0], "error");
      else if (success) say(success);
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  const update = (patch: Partial<Boost>, success?: string) => {
    if (!selected) return;
    void commit({ ...selected, ...patch }, success);
  };

  const updateRule = (index: number, rule: Rule, success?: string) => {
    if (!selected) return;
    const rules = selected.rules.map((entry, i) => (i === index ? rule : entry));
    void commit({ ...selected, rules }, success);
  };

  const announceLiveUpdate = () => {
    const live = engine.lastLiveUpdate();
    if (!live || live.at <= lastLiveAtRef.current) return;
    lastLiveAtRef.current = live.at;
    const filesLabel = live.files.length > 0 ? live.files.join(", ") : "styles.css";
    if (live.kind === "js") {
      say(`${live.boostName}: script.js changed — reload tab to run it.`, "info");
    } else if (live.kind === "both") {
      say(`${live.boostName}: ${filesLabel} updated live · reload tab for script.js.`, "info");
    } else {
      say(`Live updated ${live.boostName} (${filesLabel}).`);
    }
  };

  // Wiring: event-driven subscriptions + lightweight fallback watch tick for
  // atomic-save editors. Avoids periodic full refresh() polls and skips
  // re-renders when SPA routes or titles change on the same host.
  const ensureWired = () => {
    if (wired.current) return;
    wired.current = true;
    wiringGen.current += 1;
    const gen = wiringGen.current;
    if (intervalId.current) {
      clearInterval(intervalId.current);
      intervalId.current = null;
    }
    if (watchIntervalId.current) {
      clearInterval(watchIntervalId.current);
      watchIntervalId.current = null;
    }
    setDirDraft(engine.dir());
    setWatchModeState(engine.watchMode());
    const initial = engine.list();
    if (initial.length > 0 && !selectedRef.current) {
      const currentTab = tabRef.current ?? detectTab();
      const primary = currentTab && isWebUrl(currentTab.url) ? primaryBoostForUrl(initial, currentTab.url) : null;
      selectBoost(primary ?? initial[0] ?? null);
    }
    activeChanged.on(() => {
      if (gen !== wiringGen.current) return;
      if (mountId !== undefined && !engine.isMountLive(mountId)) {
        cleanupTimers();
        return;
      }
      const next = detectTab();
      setTabIfChanged(next);
      if (next && isWebUrl(next.url)) {
        const primary = primaryBoostForUrl(engine.list(), next.url);
        if (primary && primary.id !== selectedRef.current) selectBoost(primary);
      }
    });
    updated.on((changedTab?: { id?: string; windowId?: string } | null) => {
      if (gen !== wiringGen.current) return;
      if (mountId !== undefined && !engine.isMountLive(mountId)) {
        cleanupTimers();
        return;
      }
      // Ignore updates from other windows or background tabs (O(1) fast path).
      if (changedTab && typeof changedTab === "object") {
        if (windowId && windowId !== "__default__" && changedTab.windowId && changedTab.windowId !== windowId) return;
        if (changedTab.id && tabRef.current?.id && changedTab.id !== tabRef.current.id) return;
      }
      setTabIfChanged(detectTab());
    });
    const handlePickApplied = (payload: { mode?: string; boostId?: string }) => {
      if (gen !== wiringGen.current) return;
      if (mountId !== undefined && !engine.isMountLive(mountId)) {
        cleanupTimers();
        return;
      }
      const list = engine.list();
      refreshList(list);
      if (payload.boostId && list.some((b) => b.id === payload.boostId)) {
        selectedRef.current = payload.boostId;
        setSelectedId(payload.boostId);
      }
      const boost = engine.get(selectedRef.current);
      if (boost) syncDraftsKeepRule(boost);
      if (payload.mode === "style" || payload.mode === "copy") {
        setPicking(null);
        if (boost && boost.rules.length > 0) setSelectedRule(boost.rules.length - 1);
        setEditorOpen(true);
        setOpenSection("rules");
        say(payload.mode === "copy" ? "Styles copied into a new rule — tweak the declarations to override." : "Rule added — add declarations below to style it.");
      } else {
        setEditorOpen(true);
        setOpenSection("zap");
        say("Element hidden. Click more, or Done in the page bar.");
      }
    };
    pickAppliedOffRef.current?.();
    pickAppliedOffRef.current = engine.onPickApplied(handlePickApplied);
    boostsChangedOffRef.current?.();
    boostsChangedOffRef.current = engine.onBoostsChanged(() => {
      if (gen !== wiringGen.current) return;
      if (mountId !== undefined && !engine.isMountLive(mountId)) {
        cleanupTimers();
        return;
      }
      const latest = engine.list();
      if (JSON.stringify(latest) !== boostsJson.current) {
        refreshList(latest);
      }
      announceLiveUpdate();
    });
    message.on((event: { topic: string; payload: unknown }) => {
      if (gen !== wiringGen.current) return;
      if (mountId !== undefined && !engine.isMountLive(mountId)) {
        cleanupTimers();
        return;
      }
      if (event.topic === TOPIC_PICK_DONE) {
        setPicking(null);
        refreshList(engine.list());
      }
    });
    // Lightweight targeted watch fallback (1.5s) for editors that use atomic
    // temp-file renames: checks ONLY the current site's boost folder and does
    // zero setState calls unless files on disk actually changed.
    watchIntervalId.current = setInterval(() => {
      if (gen !== wiringGen.current) return;
      if (mountId !== undefined && !engine.isMountLive(mountId)) {
        cleanupTimers();
        return;
      }
      if (!engine.watchMode() || watchBusyRef.current) return;
      const targetId = watchedIdRef.current;
      if (!targetId) return;
      watchBusyRef.current = true;
      void engine
        .syncBoost(targetId)
        .then((res) => {
          if (gen !== wiringGen.current) return;
          if (res.changed) {
            refreshList(engine.list());
            announceLiveUpdate();
          }
        })
        .catch(() => {
          // Folder may have been removed externally; OS root watcher reconciles it.
        })
        .finally(() => {
          watchBusyRef.current = false;
        });
    }, 1500);
  };
  if (!dismissed && (mountId === undefined || engine.isMountLive(mountId))) ensureWired();

  // Auto-select: follow the open website. Re-evaluated whenever an input
  // changes — panel (re)open, tab/site change, boosts finishing their
  // async load, or the site's primary boost changing — so a late load
  // can never leave the editor pointing at the wrong boost. A manual
  // selection survives until one of those inputs changes.
  {
    const opens = engine.panelOpens();
    const primary = tab && isWebUrl(tab.url) ? primaryBoostForUrl(boosts, tab.url) : null;
    const autoKey = `${opens}|${tab?.id ?? ""}|${tabHost}|${primary ? primary.id : ""}|${boosts.length > 0}`;
    if (autoKey !== autoKeyRef.current) {
      autoKeyRef.current = autoKey;
      if (autoTimer.current) {
        clearTimeout(autoTimer.current);
        autoTimer.current = null;
      }
      if (primary) {
        autoTimer.current = setTimeout(() => {
          autoTimer.current = null;
          if (mountId !== undefined && !engine.isMountLive(mountId)) return;
          setListOpen(false);
          if (primary.id !== selectedRef.current) selectBoost(primary);
        }, 0);
      } else if (tabHost) {
        autoTimer.current = setTimeout(() => {
          autoTimer.current = null;
          if (mountId !== undefined && !engine.isMountLive(mountId)) return;
          setListOpen(true);
        }, 0);
      }
    }
  }

  const beginPick = async (mode: "zap" | "style" | "copy", target?: Boost | null) => {
    const boost = target ?? selected;
    if (!boost) return;
    try {
      setPicking(mode);
      await engine.startPick(boost.id, mode, windowId);
      say(mode === "zap" ? "Reloading the tab — click elements to hide them." : mode === "copy" ? "Reloading the tab — click an element to copy its styles." : "Reloading the tab — click an element to style it.", "info");
    } catch (error) {
      setPicking(null);
      say(errorText(error), "error");
    }
  };

  const filtered = boosts.filter((boost) => {
    if (!search.trim()) return true;
    const needle = search.trim().toLowerCase();
    return boost.name.toLowerCase().includes(needle) || boost.matches.some((pattern) => pattern.toLowerCase().includes(needle));
  });

  const rule = selected && selectedRule >= 0 ? selected.rules[selectedRule] ?? null : null;

  const addDeclaration = (declaration: string) => {
    if (!selected || !rule) return;
    if (!validDeclaration(declaration)) {
      say("Declarations look like: background-color: #111 !important", "error");
      return;
    }
    updateRule(selectedRule, { ...rule, declarations: upsertDeclaration(rule.declarations, declaration) });
    setDeclDraft("");
  };

  const boostBadges = (boost: Boost): string[] => [
    ...(boost.css.trim() ? ["CSS"] : []),
    ...(boost.js.trim() ? ["JS"] : []),
    ...(boost.zaps.length > 0 ? [`${boost.zaps.length} zap${boost.zaps.length === 1 ? "" : "s"}`] : []),
    ...(boost.rules.length > 0 ? [`${boost.rules.length} rule${boost.rules.length === 1 ? "" : "s"}`] : []),
  ];

  const resizeStart = (payload: { x: number; y: number }) => {
    if (!windowId || popped || typeof payload?.x !== "number") return;
    resizeRef.current = { sx: payload.x, w0: sidebarWidthRef.current, side: sidebarSide, startedAt: Date.now() };
    setResizing(true);
  };
  const resizeMove = (payload: { x: number; y: number; buttons?: number }) => {
    const drag = resizeRef.current;
    if (!drag || typeof payload?.x !== "number") return;
    if (typeof payload.buttons === "number" && payload.buttons === 0) {
      resizeEnd();
      return;
    }
    const dx = payload.x - drag.sx;
    const raw = drag.side === "right" ? drag.w0 - dx : drag.w0 + dx;
    const next = Math.min(640, Math.max(280, Math.round(raw)));
    if (next === sidebarWidthRef.current) return;
    setSidebarWidth(next);
  };
  const resizeEnd = () => {
    if (!resizeRef.current && !resizing) return;
    resizeRef.current = null;
    setResizing(false);
    void engine.setSidebarWidth(sidebarWidthRef.current);
  };

  const dragStart =
    (mode: "move" | "resize" | "resize-e" | "resize-s") =>
    (payload: { x: number; y: number }) => {
      if (!popped || typeof payload?.x !== "number" || typeof payload?.y !== "number") return;
      const g = geomRef.current;
      const immediate = mode !== "move";
      dragRef.current = {
        mode,
        sx: payload.x,
        sy: payload.y,
        x0: g.x,
        y0: g.y,
        w0: g.w,
        h0: g.h,
        active: immediate,
        startedAt: Date.now(),
      };
      if (immediate) setDragging(true);
    };
  const dragMove = (payload: { x: number; y: number; buttons?: number }) => {
    const drag = dragRef.current;
    if (!drag || typeof payload?.x !== "number" || typeof payload?.y !== "number") return;
    if (typeof payload.buttons === "number" && payload.buttons === 0) {
      dragEnd();
      return;
    }
    const dx = payload.x - drag.sx;
    const dy = payload.y - drag.sy;
    if (!drag.active) {
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      drag.active = true;
      setDragging(true);
    }
    let next = geomRef.current;
    if (drag.mode === "move") {
      next = {
        x: Math.max(0, Math.min(2000, Math.round(drag.x0 + dx))),
        y: Math.max(0, Math.min(1200, Math.round(drag.y0 + dy))),
        w: drag.w0,
        h: drag.h0,
      };
    } else if (drag.mode === "resize") {
      next = {
        x: drag.x0,
        y: drag.y0,
        w: Math.max(300, Math.min(720, Math.round(drag.w0 + dx))),
        h: Math.max(320, Math.min(1000, Math.round(drag.h0 + dy))),
      };
    } else if (drag.mode === "resize-e") {
      next = {
        x: drag.x0,
        y: drag.y0,
        w: Math.max(300, Math.min(720, Math.round(drag.w0 + dx))),
        h: drag.h0,
      };
    } else {
      next = {
        x: drag.x0,
        y: drag.y0,
        w: drag.w0,
        h: Math.max(320, Math.min(1000, Math.round(drag.h0 + dy))),
      };
    }
    if (
      next.x === geomRef.current.x &&
      next.y === geomRef.current.y &&
      next.w === geomRef.current.w &&
      next.h === geomRef.current.h
    ) {
      return;
    }
    setGeom(next);
  };
  const dragEnd = () => {
    const active = dragRef.current?.active === true;
    if (!dragRef.current && !dragging) return;
    dragRef.current = null;
    setDragging(false);
    if (active) void engine.setPopGeom(geomRef.current);
  };

  const closeThisPanel = () => {
    cleanupTimers();
    dragRef.current = null;
    resizeRef.current = null;
    setDragging(false);
    setResizing(false);
    setDismissed(true);
    void (popped ? engine.closePopped(windowId, mountId) : engine.closePanel(windowId, mountId));
  };

  const header = (
    <div class="relative shrink-0">
      <LiquidGlass radius={0} />
      <div class="relative flex flex-col gap-1 px-3 py-1.5 border-b border-border">
        <div class="flex flex-row items-center gap-1.5">
          <div
            class={`flex-1 min-w-0 ${popped ? (dragging ? "cursor-grabbing" : "cursor-grab") : ""}`}
            onMouseDown={popped ? dragStart("move") : undefined}
          >
            <div class="truncate text-sm font-semibold">Boosts</div>
            <div class="text-xs text-muted truncate">
              {`${tabHost ? `for ${tabHost}` : "site styles"} · ${onCount} on`}
            </div>
          </div>
          <div class="flex flex-row items-center gap-1 shrink-0">
            <div class="text-xs text-muted whitespace-nowrap">All off</div>
            <Switch
              on={allOff}
              onClick={() => {
                void engine.setAllOff(!allOff).then(() => {
                  refreshList(engine.list());
                  say(allOff ? "Boosts are back on." : "All Boosts are off. Nothing is injected.");
                });
              }}
            />
          </div>
          {popped ? (
            <Btn label="Dock" quiet onClick={() => void engine.dockBack(windowId)} />
          ) : windowId ? (
            <div class="flex flex-row items-center gap-1 shrink-0">
              <Btn
                label={sidebarSide === "right" ? "Left" : "Right"}
                quiet
                onClick={() => {
                  const next = sidebarSide === "right" ? "left" : "right";
                  setSidebarSideState(next);
                  void engine.setSidebarSide(next);
                }}
              />
              <Btn label="Pop out" quiet onClick={() => void engine.popOut(windowId)} />
            </div>
          ) : null}
          {windowId || popped ? <Btn label="Close" quiet onClick={closeThisPanel} /> : null}
        </div>
        {status.text ? (
          <div class="flex flex-row items-center gap-2">
            <div class={`size-2 rounded-full shrink-0 ${status.kind === "error" ? "bg-danger" : status.kind === "info" ? "bg-accent" : "bg-success"}`} />
            <div class="flex-1 min-w-0"><div class={`text-xs truncate ${status.kind === "error" ? "text-danger" : "text-muted"}`}>{status.text}</div></div>
          </div>
        ) : null}
      </div>
    </div>
  );

  const body = (
    <div class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-3">
      <div class="flex flex-col gap-2 w-full">
        <SectionTitle title="This site" hint={tabHost || "open a website to boost it"} />
        <Card>
          {tab && isWebUrl(tab.url) ? (
            <div class="flex flex-row items-center gap-2">
              <Favicon url={tab.url} favicon={tab.favicon ?? undefined} size={18} />
              <div class="flex flex-col flex-1 min-w-0">
                <div class="text-sm font-medium truncate">{tabHost}</div>
                <div class="text-xs text-muted truncate">
                  {siteBoosts.length > 0
                    ? `${siteBoosts.filter((b) => b.enabled && !allOff).length} active · ${siteBoosts.length} total`
                    : tab.title || tab.url}
                </div>
              </div>
              <Btn
                label={siteBoosts.length === 0 ? "Boost this site" : "New boost"}
                primary={siteBoosts.length === 0}
                onClick={() => {
                  const targetUrl = (tabRef.current ?? tab).url;
                  void engine
                    .newBoostForUrl(targetUrl)
                    .then((boost) => {
                      refreshList(engine.list(), false);
                      selectBoost(boost);
                      setEditorOpen(true);
                      setOpenSection("color");
                      say(`Boost created for ${tabHost}. Pick a tint, zap, or write CSS.`);
                    })
                    .catch((error) => say(errorText(error), "error"));
                }}
              />
            </div>
          ) : (
            <div class="flex flex-col gap-1 w-full">
              <div class="text-xs text-muted w-full">No web page in the active tab. Open a site, then boost it from here.</div>
              <div class="text-xs text-muted truncate">{`Tab check — ${diag}`}</div>
            </div>
          )}
          {siteBoosts.length === 0 && tab && isWebUrl(tab.url) ? (
            <div class="text-xs text-muted w-full">No boost matches this page yet. Create one to start styling this site.</div>
          ) : null}
          {siteBoosts.map((boost) => (
            <div key={boost.id} class="flex flex-row items-center gap-2">
              <div class={`size-2 rounded-full shrink-0 ${boost.enabled && !allOff ? "bg-success" : "bg-muted"}`} />
              <div class="flex flex-col flex-1 min-w-0">
                <div class="text-xs font-medium truncate">{boost.name}</div>
                <div class="text-xs text-muted truncate">
                  {`${boost.enabled ? "Active" : "Off"}${boost.matches[0] ? ` · ${boost.matches[0]}` : ""}`}
                </div>
              </div>
              <Btn
                label={selectedId === boost.id && editorOpen ? "Close editor" : "Edit"}
                active={selectedId === boost.id && editorOpen}
                onClick={() => {
                  selectBoost(boost);
                  setEditorOpen(!(selectedId === boost.id && editorOpen));
                  setListOpen(false);
                }}
              />
              <Switch
                on={boost.enabled}
                onClick={() => void commit({ ...boost, enabled: !boost.enabled }, boost.enabled ? "Boost off for this site." : "Boost on.")}
              />
            </div>
          ))}
          {activeSiteBoost ? (
            <div class="flex flex-col gap-2 w-full">
              <div class="flex flex-row items-center gap-1.5">
                <div class="text-xs text-muted whitespace-nowrap">Look</div>
                <div class="flex flex-row flex-wrap gap-1 items-center flex-1 min-w-0">
                  {TINTS.filter((t) => [null, "#f7f1e3", "#e6eefc", "#fbe7ec", "#14181d", "#101a2e"].includes(t.color)).map((tint) =>
                    tint.color === null ? (
                      <div
                        key={tint.label}
                        class={`size-6 rounded-full cursor-pointer border-2 flex flex-row items-center justify-center ${
                          (activeSiteBoost.tint ?? null) === null ? "border-accent" : "border-transparent"
                        }`}
                        onClick={() => {
                          const target = activeSiteBoost;
                          selectBoost(target);
                          void commit({ ...target, tint: null }, "Tint cleared.");
                        }}
                      >
                        <div class="size-4 rounded-full border border-border bg-surface flex flex-row items-center justify-center">
                          <div class="text-xs text-muted">∅</div>
                        </div>
                      </div>
                    ) : (
                      <div
                        key={tint.label}
                        class={`size-6 rounded-full cursor-pointer border-2 flex flex-row items-center justify-center ${
                          activeSiteBoost.tint === tint.color ? "border-accent" : "border-transparent"
                        }`}
                        onClick={() => {
                          const target = activeSiteBoost;
                          selectBoost(target);
                          void commit({ ...target, tint: tint.color, autoText: true }, "Tint applied.");
                        }}
                      >
                        <div class={`size-4 rounded-full border border-border bg-[${tint.color}]`} />
                      </div>
                    ),
                  )}
                </div>
                <Btn
                  label="Shuffle"
                  quiet
                  onClick={() => {
                    const target = activeSiteBoost;
                    selectBoost(target);
                    void commit(shuffleBoost(target, Math.random), "Shuffled tint and font.");
                  }}
                />
              </div>
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn
                  label="Zap element"
                  onClick={() => {
                    const target = activeSiteBoost;
                    selectBoost(target);
                    setOpenSection("zap");
                    void beginPick("zap", target);
                  }}
                />
                <Btn
                  label="Style element"
                  onClick={() => {
                    const target = activeSiteBoost;
                    selectBoost(target);
                    setOpenSection("rules");
                    void beginPick("style", target);
                  }}
                />
                <Btn
                  label="Edit CSS"
                  onClick={() => {
                    const target = activeSiteBoost;
                    selectBoost(target);
                    void engine
                      .ensureBoostFile(target.id, "styles.css")
                      .then((filePath) => realHost.openPath(filePath))
                      .then(() => {
                        say(
                          watchMode
                            ? `Watching ${target.name}/styles.css — saves update live without reload.`
                            : `Opened ${target.name}/styles.css — turn on Live watch or click Apply file.`,
                          "info",
                        );
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              </div>
              <div class="flex flex-row items-center gap-2 pt-0.5">
                <div class={`size-2 rounded-full shrink-0 ${watchMode && activeSiteBoost.enabled && !allOff ? "bg-success" : "bg-muted"}`} />
                <div class="flex-1 min-w-0">
                  <div class="text-xs text-muted truncate">
                    {watchMode ? "Live watch · styles.css & boost.json update live" : "Live watch paused · edits won't auto-apply"}
                  </div>
                </div>
                <Switch
                  on={watchMode}
                  onClick={() => {
                    const next = !watchMode;
                    setWatchModeState(next);
                    void engine.setWatchMode(next).then(() => {
                      say(next ? "Live watch on — CSS edits update this page without reload." : "Live watch paused.");
                    });
                  }}
                />
              </div>
            </div>
          ) : null}
        </Card>
      </div>

      {selected && !editorOpen && !siteBoosts.some((b) => b.id === selected.id) ? (
        <div class="flex flex-col gap-2 w-full">
          <Card>
            <div class="flex flex-row items-center gap-2">
              <div class={`size-2 rounded-full shrink-0 ${selected.enabled && !allOff ? "bg-success" : "bg-muted"}`} />
              <div class="flex flex-col flex-1 min-w-0">
                <div class="text-xs font-medium truncate">{`Editing: ${selected.name}`}</div>
                <div class="text-xs text-muted truncate">{selected.matches[0] ?? ""}</div>
              </div>
              <Btn label="Open editor" primary onClick={() => setEditorOpen(true)} />
              <Switch on={selected.enabled} onClick={() => update({ enabled: !selected.enabled })} />
            </div>
          </Card>
        </div>
      ) : null}

      {selected && editorOpen ? (
        <div class="flex flex-col gap-2 w-full">
          <div class="flex flex-row items-center gap-2 px-0.5 w-full">
            <div class="text-xs font-semibold text-muted uppercase whitespace-nowrap">Edit boost</div>
            <div class="flex-1 min-w-0"><div class="text-xs text-muted truncate">{selected.enabled ? "changes apply live" : "turn it on to apply"}</div></div>
            <Btn label="Done" quiet onClick={() => setEditorOpen(false)} />
          </div>
          <Card>
            <div class="flex flex-col gap-2 w-full">
              {selected.tint === null && selected.font === "default" && selected.scale === 100 && selected.zaps.length === 0 && selected.rules.length === 0 && !selected.css.trim() && !selected.js.trim() && !selected.invert && selected.hue === 0 && selected.brightness === 100 && selected.contrast === 100 && selected.saturation === 100 && selected.textCase === "none" ? (
                <div class="text-xs text-muted w-full">This boost is empty. Start with a tint or font below, or use Zap/Style on the page.</div>
              ) : null}
              <TextInput
                key={`${selected.id}-name`}
                value={nameDraft}
                placeholder="Boost name"
                onChange={(value: string) => setNameDraft(value)}
                onSubmit={(value: string) => {
                  const name = value.trim();
                  if (name) update({ name }, "Renamed.");
                }}
              />
              <TextInput
                key={`${selected.id}-pattern`}
                value={patternDraft}
                placeholder="*://*.example.com/*"
                onChange={(value: string) => setPatternDraft(value)}
                onSubmit={(value: string) => {
                  const check = validatePattern(value);
                  if (!check.ok) {
                    say(check.error, "error");
                    return;
                  }
                  update({ matches: [value.trim(), ...selected.matches.slice(1)] }, "Site pattern updated.");
                }}
              />
              {selected.matches.length > 1 ? (
                <div class="text-xs text-muted w-full">{`+${selected.matches.length - 1} more patterns in boost.json`}</div>
              ) : null}
              <SwitchRow
                label="Include subdomains"
                hint={selected.matches[0] ?? ""}
                on={isSubdomainPattern(selected.matches[0] ?? "")}
                onClick={() =>
                  update(
                    { matches: [withSubdomains(selected.matches[0] ?? "", !isSubdomainPattern(selected.matches[0] ?? "")), ...selected.matches.slice(1)] },
                    "Pattern updated.",
                  )
                }
              />
              <SwitchRow label="Enabled" on={selected.enabled} onClick={() => update({ enabled: !selected.enabled })} />
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn
                  label="Apply file"
                  primary
                  onClick={() => {
                    void engine
                      .syncBoost(selected.id)
                      .then(({ boost, changed, jsChanged }) => {
                        refreshList(engine.list());
                        selectedRef.current = boost.id;
                        setSelectedId(boost.id);
                        syncDraftsKeepRule(boost);
                        if (jsChanged) {
                          say(`${boost.name}: CSS applied live · click Reload tab for script.js.`, "info");
                        } else if (changed) {
                          say(`Applied ${boost.name} from file live (no page reload).`);
                        } else {
                          say(`${boost.name} is already up to date with disk.`);
                        }
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Reload tab"
                  quiet
                  onClick={() => {
                    void engine
                      .reloadBoost(selected.id)
                      .then(({ boost, tabs }) => {
                        refreshList(engine.list());
                        selectedRef.current = boost.id;
                        setSelectedId(boost.id);
                        syncDraftsKeepRule(boost);
                        say(`Reloaded ${boost.name} · ${tabs} tab${tabs === 1 ? "" : "s"} refreshed.`);
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn label="Shuffle" onClick={() => void commit(shuffleBoost(selected, Math.random), "Shuffled — new tint and font.")} />
                <Btn
                  label="Duplicate"
                  onClick={() => {
                    void engine
                      .duplicate(selected.id)
                      .then((copy) => {
                        refreshList(engine.list(), false);
                        selectBoost(copy);
                        say("Duplicated.");
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Reset edits"
                  onClick={() => {
                    void engine
                      .resetEdits(selected.id)
                      .then((boost) => {
                        refreshList(engine.list());
                        selectBoost(boost);
                        say("Controls reset. Your CSS/JS files were kept.");
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn label="Delete" danger onClick={() => setConfirmDelete(true)} />
              </div>
            </div>

            <Divider />

            <Disclosure title="Color" hint={selected.tint ? selected.tint : "tint, contrast, filters"} open={openSection === "color"} onToggle={() => setOpenSection(openSection === "color" ? "none" : "color")}>
              <div class="flex flex-row flex-wrap gap-1.5 items-center">
                {TINTS.map((tint) =>
                  tint.color === null ? (
                    <div
                      key={tint.label}
                      class={`size-8 rounded-full cursor-pointer border-2 flex flex-row items-center justify-center ${
                        selected.tint === null ? "border-accent" : "border-transparent"
                      }`}
                      onClick={() => update({ tint: null })}
                    >
                      <div class="size-6 rounded-full border border-border bg-surface flex flex-row items-center justify-center">
                        <div class="text-xs text-muted">∅</div>
                      </div>
                    </div>
                  ) : (
                    <div
                      key={tint.label}
                      class={`size-8 rounded-full cursor-pointer border-2 flex flex-row items-center justify-center ${
                        selected.tint === tint.color ? "border-accent" : "border-transparent"
                      }`}
                      onClick={() => update({ tint: tint.color })}
                    >
                      <div class={`size-6 rounded-full border border-border bg-[${tint.color}]`} />
                    </div>
                  ),
                )}
              </div>
              <div class="flex flex-row gap-2 items-center">
                <div class="flex-1">
                  <TextInput
                    key={`${selected.id}-hex`}
                    value={hexDraft}
                    placeholder="#f7f1e3 — Enter to apply"
                    onChange={(value: string) => setHexDraft(value)}
                    onSubmit={(value: string) => {
                      const hex = value.trim().toLowerCase();
                      if (!/^#[0-9a-f]{6}$/.test(hex)) {
                        say("Use a hex color like #f7f1e3.", "error");
                        return;
                      }
                      update({ tint: hex }, "Tint applied.");
                    }}
                  />
                </div>
                <Btn
                  label="Reset colors"
                  quiet
                  onClick={() => update({ tint: null, invert: false, hue: 0, brightness: 100, contrast: 100, saturation: 100 }, "Colors reset.")}
                />
              </div>
              <SwitchRow label="Auto text color" hint="Readable text on the tint" on={selected.autoText} onClick={() => update({ autoText: !selected.autoText })} />
              <SwitchRow label="Tint Ardia chrome" hint="Sidebar and toolbar follow the tint" on={selected.tintChrome} onClick={() => update({ tintChrome: !selected.tintChrome })} />
              <SwitchRow label="Invert lightness" hint="Photos and video keep their colors" on={selected.invert} onClick={() => update({ invert: !selected.invert })} />
              <StepperRow label="Hue rotate" display={`${selected.hue}°`} onMinus={() => update({ hue: Math.max(-180, selected.hue - 15) })} onPlus={() => update({ hue: Math.min(180, selected.hue + 15) })} />
              <StepperRow label="Brightness" display={`${selected.brightness}%`} onMinus={() => update({ brightness: Math.max(50, selected.brightness - 5) })} onPlus={() => update({ brightness: Math.min(150, selected.brightness + 5) })} />
              <StepperRow label="Contrast" display={`${selected.contrast}%`} onMinus={() => update({ contrast: Math.max(50, selected.contrast - 5) })} onPlus={() => update({ contrast: Math.min(150, selected.contrast + 5) })} />
              <StepperRow label="Saturation" display={`${selected.saturation}%`} onMinus={() => update({ saturation: Math.max(0, selected.saturation - 5) })} onPlus={() => update({ saturation: Math.min(200, selected.saturation + 5) })} />
            </Disclosure>

            <Divider />

            <Disclosure title="Type" hint={selected.font !== "default" || selected.scale !== 100 || selected.textCase !== "none" ? `${selected.scale}%` : "font, size, case"} open={openSection === "type"} onToggle={() => setOpenSection(openSection === "type" ? "none" : "type")}>
              <div class="flex flex-row flex-wrap gap-1.5">
                {FONTS.map((font) => (
                  <Btn key={font.id} label={font.label} active={selected.font === font.id} onClick={() => update({ font: font.id })} />
                ))}
              </div>
              <StepperRow label="Size" display={`${selected.scale}%`} onMinus={() => update({ scale: Math.max(90, selected.scale - 5) })} onPlus={() => update({ scale: Math.min(150, selected.scale + 5) })} />
              <Segmented
                value={selected.textCase}
                options={[
                  { value: "none", label: "Site case" },
                  { value: "lowercase", label: "lower" },
                  { value: "uppercase", label: "UPPER" },
                  { value: "capitalize", label: "Capitalized" },
                ]}
                onPick={(value) => update({ textCase: value as TextCase })}
              />
            </Disclosure>

            <Divider />

            <Disclosure title="Zap & style" hint={selected.zaps.length > 0 ? `${selected.zaps.length} zapped` : "hide/copy elements"} open={openSection === "zap"} onToggle={() => setOpenSection(openSection === "zap" ? "none" : "zap")}>
              <div class="text-xs text-muted w-full">Pick elements on the page. Zaps hide them; Copy styles grabs computed CSS into a rule.</div>
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn label={picking === "zap" ? "Zapping…" : "Zap element"} primary={picking === "zap"} onClick={() => void beginPick("zap")} />
                <Btn label={picking === "copy" ? "Copying…" : "Copy styles"} primary={picking === "copy"} onClick={() => void beginPick("copy")} />
              </div>
              {selected.zaps.length > 0 ? (
                <div class="flex flex-col gap-1.5">
                  <div class="text-xs text-muted w-full">Zapped elements — Restore brings one back</div>
                  {selected.zaps.map((zap, index) => (
                    <div key={`${zap.selector}-${index}`} class="flex flex-row items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5">
                      <div class="flex-1 min-w-0"><div class="text-xs truncate">{zap.label}</div></div>
                      {zap.relatedSelector && zap.relatedCount > 1 ? (
                        <Segmented
                          value={zap.useRelated ? "all" : "one"}
                          options={[
                            { value: "one", label: "This only" },
                            { value: "all", label: `All ×${zap.relatedCount}` },
                          ]}
                          onPick={(value) =>
                            update({
                              zaps: selected.zaps.map((entry, i) => (i === index ? { ...entry, useRelated: value === "all" } : entry)),
                            })
                          }
                        />
                      ) : null}
                      <Btn label="Restore" quiet onClick={() => update({ zaps: selected.zaps.filter((_, i) => i !== index) }, "Element restored.")} />
                    </div>
                  ))}
                </div>
              ) : (
                <div class="text-xs text-muted w-full">No zapped elements yet.</div>
              )}
            </Disclosure>

            <Divider />

            <Disclosure title="CSS rules" hint={selected.rules.length > 0 ? `${selected.rules.length} rule${selected.rules.length === 1 ? "" : "s"}` : "style picked elements"} open={openSection === "rules"} onToggle={() => setOpenSection(openSection === "rules" ? "none" : "rules")}>
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn label={picking === "style" ? "Picking…" : "Style element"} primary={picking === "style"} onClick={() => void beginPick("style")} />
              </div>
              {selected.rules.length === 0 ? (
                <div class="text-xs text-muted w-full">No rules yet. Use Style element to pick one, then add declarations.</div>
              ) : null}
              {selected.rules.map((entry, index) => (
                <div
                  key={`${entry.selector}-${index}`}
                  class={`flex flex-row items-center gap-2 rounded-lg border px-2.5 py-1.5 cursor-pointer ${
                    index === selectedRule ? "bg-surface-hover border-accent" : "border-border bg-background hover:bg-surface-hover"
                  }`}
                  onClick={() => setSelectedRule(index === selectedRule ? -1 : index)}
                >
                  <div class="flex-1 min-w-0"><div class="text-xs font-medium truncate">{entry.label}</div></div>
                  <Badge label={`${entry.declarations.length} decl`} />
                  <div class="text-xs text-muted w-3 shrink-0">{index === selectedRule ? "▾" : "›"}</div>
                </div>
              ))}
              {rule ? (
                <div class="flex flex-col gap-2 rounded-lg border border-border bg-background px-2.5 py-2.5">
                  <div class="text-xs text-muted font-mono truncate">{rule.selector}</div>
                  {rule.candidates.length > 1 ? (
                    <div class="flex flex-col gap-1">
                      <div class="text-xs text-muted w-full">Selector candidates</div>
                      <div class="flex flex-row flex-wrap gap-1.5">
                        {rule.candidates.map((candidate) => (
                          <Btn
                            key={candidate}
                            label={shortText(candidate, 26)}
                            active={rule.selector === candidate}
                            onClick={() => updateRule(selectedRule, { ...rule, selector: candidate })}
                          />
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {rule.declarations.map((declaration) => (
                    <div key={declaration} class="flex flex-row items-center gap-2">
                      <div class="flex-1 min-w-0"><div class="text-xs font-mono truncate">{declaration}</div></div>
                      <Btn
                        label="×"
                        quiet
                        onClick={() =>
                          updateRule(selectedRule, {
                            ...rule,
                            declarations: rule.declarations.filter((entry) => entry !== declaration),
                          })
                        }
                      />
                    </div>
                  ))}
                  <div class="flex flex-col gap-1">
                    <div class="text-xs text-muted w-full">Quick add</div>
                    <div class="flex flex-row flex-wrap gap-1.5">
                      <Btn label="Hide" onClick={() => addDeclaration("display: none !important;")} />
                      <Btn label="Bold" onClick={() => addDeclaration("font-weight: 700 !important;")} />
                      <Btn label="Text −" onClick={() => addDeclaration(fontSizeDeclaration(rule.declarations, -10))} />
                      <Btn label="Text +" onClick={() => addDeclaration(fontSizeDeclaration(rule.declarations, 10))} />
                      <Btn
                        label="Width 720"
                        onClick={() => {
                          let declarations = upsertDeclaration(rule.declarations, "max-width: 720px !important;");
                          declarations = upsertDeclaration(declarations, "margin-left: auto !important;");
                          declarations = upsertDeclaration(declarations, "margin-right: auto !important;");
                          updateRule(selectedRule, { ...rule, declarations });
                        }}
                      />
                      <Btn label="Rounded" onClick={() => addDeclaration("border-radius: 12px !important;")} />
                      <Btn
                        label="Flat"
                        onClick={() => {
                          let declarations = upsertDeclaration(rule.declarations, "box-shadow: none !important;");
                          declarations = upsertDeclaration(declarations, "border: none !important;");
                          updateRule(selectedRule, { ...rule, declarations });
                        }}
                      />
                      <Btn label="Pad 16" onClick={() => addDeclaration("padding: 16px !important;")} />
                      <Btn label="Text dark" onClick={() => addDeclaration("color: #14181d !important;")} />
                      <Btn label="Text light" onClick={() => addDeclaration("color: #f5f7fa !important;")} />
                      <Btn label="Bg paper" onClick={() => addDeclaration("background-color: #f7f1e3 !important;")} />
                      <Btn label="Bg ink" onClick={() => addDeclaration("background-color: #14181d !important;")} />
                      <Btn label="Bg clear" onClick={() => addDeclaration("background-color: transparent !important;")} />
                    </div>
                  </div>
                  <TextInput
                    value={declDraft}
                    placeholder="Add declaration — e.g. letter-spacing: 0.02em !important"
                    onChange={(value: string) => setDeclDraft(value)}
                    onSubmit={(value: string) => addDeclaration(value)}
                  />
                  <div class="flex flex-row gap-1.5">
                    <Btn
                      label="Copy CSS"
                      onClick={() => {
                        const text = `${rule.selector} {\n${rule.declarations.map((declaration) => `  ${declaration}`).join("\n")}\n}`;
                        void writeText(text)
                          .then(() => say("Rule CSS copied — paste it anywhere."))
                          .catch((error) => say(errorText(error), "error"));
                      }}
                    />
                    <Btn
                      label="Delete rule"
                      danger
                      onClick={() => {
                        update({ rules: selected.rules.filter((_, i) => i !== selectedRule) }, "Rule deleted.");
                        setSelectedRule(-1);
                      }}
                    />
                  </div>
                </div>
              ) : null}
            </Disclosure>

            <Divider />

            <Disclosure title="Custom CSS" hint={selected.css.trim() ? `${selected.css.length} chars` : "styles.css"} open={openSection === "css"} onToggle={() => setOpenSection(openSection === "css" ? "none" : "css")}>
              <div class="text-xs text-muted w-full">
                {watchMode
                  ? "Live watch is on — saving styles.css in your editor updates this page live without reloading."
                  : "Live watch is paused — click Apply now after editing styles.css."}
              </div>
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn
                  label="Edit file"
                  primary
                  onClick={() => {
                    void engine
                      .ensureBoostFile(selected.id, "styles.css")
                      .then((filePath) => realHost.openPath(filePath))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Apply now"
                  onClick={() => {
                    void engine
                      .syncBoost(selected.id)
                      .then(({ boost, changed }) => {
                        refreshList(engine.list());
                        selectedRef.current = boost.id;
                        setSelectedId(boost.id);
                        syncDraftsKeepRule(boost);
                        say(changed ? `Applied ${boost.name}/styles.css live.` : "styles.css is already live.");
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Paste"
                  onClick={() => {
                    void readText()
                      .then((text) => {
                        if (text) update({ css: text }, "CSS pasted and applied.");
                        else say("Clipboard is empty.", "error");
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Copy"
                  onClick={() => {
                    void writeText(selected.css)
                      .then(() => say("CSS copied."))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              </div>
              <div class="flex flex-col gap-1">
                <div class="text-xs text-muted w-full">Presets</div>
                <div class="flex flex-row flex-wrap gap-1.5">
                  {CSS_PRESETS.map((preset) => (
                    <Btn
                      key={preset.id}
                      label={preset.label}
                      active={hasPreset(selected.css, preset.id)}
                      onClick={() =>
                        update(
                          { css: hasPreset(selected.css, preset.id) ? removePreset(selected.css, preset.id) : applyPreset(selected.css, preset.id) },
                          hasPreset(selected.css, preset.id) ? "Preset removed." : "Preset added to styles.css.",
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            </Disclosure>

            <Divider />

            <Disclosure title="Custom JavaScript" hint={selected.js.trim() ? `${selected.js.length} chars` : "script.js"} open={openSection === "js"} onToggle={() => setOpenSection(openSection === "js" ? "none" : "js")}>
              <div class="text-xs text-muted w-full">Runs after reload. In ISOLATED world you get `boost.send/on`.</div>
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn
                  label="Edit file"
                  onClick={() => {
                    void engine
                      .ensureBoostFile(selected.id, "script.js")
                      .then((filePath) => realHost.openPath(filePath))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Paste"
                  onClick={() => {
                    void readText()
                      .then((text) => {
                        if (text) update({ js: text }, "JavaScript pasted. Reload the tab to run it.");
                        else say("Clipboard is empty.", "error");
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Copy"
                  onClick={() => {
                    void writeText(selected.js)
                      .then(() => say("JavaScript copied."))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Reload matching tabs"
                  onClick={() => {
                    void engine
                      .reloadMatching(selected)
                      .then((count) => say(`Reloaded ${count} tab${count === 1 ? "" : "s"}.`))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              </div>
              <div class="flex flex-col gap-1">
                <div class="text-xs text-muted w-full">Run at</div>
                <Segmented
                  value={selected.runAt}
                  options={[
                    { value: "document_start", label: "Start" },
                    { value: "document_end", label: "End" },
                    { value: "document_idle", label: "Idle" },
                  ]}
                  onPick={(value) => update({ runAt: value as Boost["runAt"] })}
                />
              </div>
              <div class="flex flex-col gap-1">
                <div class="text-xs text-muted w-full">World</div>
                <Segmented
                  value={selected.world}
                  options={[
                    { value: "ISOLATED", label: "Isolated (bridge)" },
                    { value: "MAIN", label: "Main" },
                  ]}
                  onPick={(value) => update({ world: value as Boost["world"] })}
                />
              </div>
            </Disclosure>
          </Card>
        </div>
      ) : null}

      <div class="flex flex-col gap-2 w-full">
        <div class="flex flex-row items-center gap-2 px-0.5 w-full">
          <div class="text-xs font-semibold text-muted uppercase whitespace-nowrap">All boosts</div>
          <div class="flex-1 min-w-0"><div class="text-xs text-muted truncate">{`${boosts.length} total`}</div></div>
          <Btn
            label={listOpen || search.trim() ? "Hide" : `Show (${boosts.length})`}
            quiet
            onClick={() => setListOpen(!(listOpen || search.trim() !== ""))}
          />
        </div>
        {listOpen || search.trim() ? (
          <div class="flex flex-col gap-1.5">
            {boosts.length > 4 ? (
              <TextInput value={search} placeholder="Filter boosts…" onChange={(value: string) => setSearch(value)} />
            ) : null}
            {filtered.length === 0 ? (
              <Card>
                <div class="text-xs text-muted w-full">
                  {search.trim() ? "No boosts match that filter." : "No boosts yet. Boost this site above, or import your Arc Boosts below."}
                </div>
              </Card>
            ) : null}
            {filtered.map((boost) => {
              const host = patternHost(boost.matches[0] ?? "").replace(/^\*\./, "");
              const badges = boostBadges(boost);
              const isSelected = boost.id === selectedId;
              return (
                <div
                  key={boost.id}
                  class={`flex flex-row items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
                    isSelected ? "bg-surface-hover border-accent" : "bg-surface border-border hover:bg-surface-hover"
                  }`}
                >
                  <div
                    class="flex-1 min-w-0 flex flex-row items-center gap-2 cursor-pointer"
                    onClick={() => {
                      selectBoost(boost);
                      setEditorOpen(true);
                      setListOpen(false);
                    }}
                  >
                    <Favicon url={`https://${host}`} size={14} />
                    <div class="flex-1 min-w-0">
                      <div class="text-xs font-medium truncate">{boost.name}</div>
                    </div>
                    <div class="text-xs text-muted truncate">
                      {`${host}${badges.length > 0 ? ` · ${badges.join(" · ")}` : ""}`}
                    </div>
                  </div>
                  <Switch on={boost.enabled} onClick={() => void commit({ ...boost, enabled: !boost.enabled })} />
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div class="flex flex-col gap-2 w-full">
        <SectionTitle title="Folder & import" hint="plain files, git-friendly" />
        <Card>
          <div class="text-xs font-mono text-muted truncate">{engine.dir()}</div>
          <div class="text-xs text-muted w-full">
            Each boost is a folder: boost.json + styles.css + script.js. Edit files directly or keep the folder in git — changes apply live.
          </div>
          <div class="flex flex-row flex-wrap gap-1.5">
            <Btn
              label="Open folder"
              onClick={() => {
                void realHost.openPath(engine.dir()).catch((error) => say(errorText(error), "error"));
              }}
            />
            <Btn
              label="Import from Arc"
              primary
              onClick={() => {
                setImportNote({ text: "Reading Arc boosts…", kind: "info" });
                say("Reading Arc boosts…", "info");
                void engine
                  .importFromArc()
                  .then((result) => {
                    refreshList(engine.list(), false);
                    if (result.error) {
                      setImportNote({ text: result.error, kind: "error" });
                      say(result.error, "error");
                    } else if (result.imported.length === 0 && result.skipped.length === 0) {
                      const msg = "No Arc boosts found to import.";
                      setImportNote({ text: msg, kind: "info" });
                      say(msg, "info");
                    } else {
                      const msg = `Imported ${result.imported.length} Arc boost${result.imported.length === 1 ? "" : "s"}${
                        result.skipped.length > 0 ? ` · skipped ${result.skipped.length}` : ""
                      }.`;
                      setImportNote({ text: msg, kind: "ok" });
                      say(msg);
                    }
                  })
                  .catch((error) => {
                    const msg = errorText(error);
                    setImportNote({ text: msg, kind: "error" });
                    say(msg, "error");
                  });
              }}
            />
            <Btn
              label="Default folder"
              onClick={() => {
                void engine
                  .resetDir()
                  .then(() => {
                    setDirDraft(engine.dir());
                    refreshList(engine.list(), false);
                    say("Using the default boosts folder.");
                  })
                  .catch((error) => say(errorText(error), "error"));
              }}
            />
          </div>
          {importNote ? (
            <div class="flex flex-row items-center gap-2">
              <div class={`size-2 rounded-full shrink-0 ${importNote.kind === "error" ? "bg-danger" : importNote.kind === "info" ? "bg-accent" : "bg-success"}`} />
              <div class={`text-xs ${importNote.kind === "error" ? "text-danger" : "text-muted"}`}>{importNote.text}</div>
            </div>
          ) : null}
          <TextInput
            value={dirDraft}
            placeholder="Custom boosts folder path (e.g. a git checkout)"
            onChange={(value: string) => setDirDraft(value)}
            onSubmit={(value: string) => {
              void engine
                .setDir(value)
                .then(() => {
                  refreshList(engine.list(), false);
                  say("Boosts folder updated.");
                })
                .catch((error) => say(errorText(error), "error"));
            }}
          />
          <div class="text-xs text-muted w-full">
            Arc import reads legacy unpacked Boosts from ~/Library/Application Support/Arc/boosts. For modern Arc Boosts 2.0 stored in Arc's local Firestore DB, run: node scripts/import-arc-boosts.mjs (writes to ~/.config/ardia/boosts).
          </div>
          {engine.problems().map((problem) => (
            <div key={problem} class="flex flex-row items-center gap-2">
              <div class="size-2 rounded-full bg-danger shrink-0" />
              <div class="text-xs text-danger">{problem}</div>
            </div>
          ))}
          <Divider />
          <div class="text-xs text-muted w-full">
            Close hides the panel (boosts keep applying); ⇧⌘B reopens. Shortcuts: ⌘⌥B toggle this site. Commands: “Boosts: Zap Element”, “Boosts: Style Element”, “Boosts: New Boost”. Plugin Inspector: ⌥⇧⌘P.
          </div>
        </Card>
      </div>
    </div>
  );

  const modal =
    confirmDelete && selected ? (
      <Modal
        open={true}
        title="Delete this Boost?"
        message={`“${selected.name}” and its folder (boost.json, styles.css, script.js) will be removed. This cannot be undone from the panel.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        destructive={true}
        onConfirm={() => {
          const id = selected.id;
          setConfirmDelete(false);
          void engine
            .remove(id)
            .then(() => {
              refreshList(engine.list(), false);
              say("Boost deleted.");
            })
            .catch((error) => say(errorText(error), "error"));
        }}
        onCancel={() => setConfirmDelete(false)}
        onDismiss={() => setConfirmDelete(false)}
      />
    ) : null;

  if (dismissed) {
    return windowId || popped ? (
      <div class="size-full">
        <NativeSlot />
      </div>
    ) : (
      <div />
    );
  }

  if (popped) {
    const box = `left-[${Math.round(geom.x)}px] top-[${Math.round(geom.y)}px] w-[${Math.round(geom.w)}px] h-[${Math.round(geom.h)}px]`;
    const dragCursor =
      dragRef.current?.mode === "resize-e"
        ? "cursor-ew-resize"
        : dragRef.current?.mode === "resize-s"
          ? "cursor-ns-resize"
          : "cursor-grabbing";
    return (
      <div
        class="relative size-full"
        onKeyDown={(payload) => {
          if (dragging && payload.key === "escape") dragEnd();
        }}
      >
        <div class="size-full">
          <NativeSlot />
        </div>
        <div
          class={`absolute flex flex-col ${box} rounded-2xl border border-border bg-surface text-foreground shadow-lg overflow-hidden`}
          onMouseMove={dragMove}
          onMouseUp={dragEnd}
        >
          {header}
          {body}
          <div
            class="absolute top-14 bottom-7 right-0 w-1.5 cursor-ew-resize"
            onMouseDown={dragStart("resize-e")}
          />
          <div
            class="absolute left-4 right-7 bottom-0 h-1.5 cursor-ns-resize"
            onMouseDown={dragStart("resize-s")}
          />
          <div
            class={`absolute bottom-0 right-0 size-7 ${dragging ? "cursor-grabbing" : "cursor-grab"} flex flex-row items-end justify-end bg-surface border-t border-l border-accent rounded-lg`}
            onMouseDown={dragStart("resize")}
          >
            <div class="text-xs text-accent pr-1 pb-0.5">◢</div>
          </div>
          {modal}
        </div>
        {dragging ? (
          <div
            class={`absolute inset-0 ${dragCursor}`}
            onMouseDown={() => {
              if (!dragRef.current || Date.now() - dragRef.current.startedAt > 120) dragEnd();
            }}
            onMouseMove={dragMove}
            onMouseUp={dragEnd}
          />
        ) : null}
      </div>
    );
  }

  if (windowId) {
    const splitter = (
      <div
        class={`w-2 shrink-0 h-full cursor-ew-resize ${
          resizing
            ? "bg-accent"
            : sidebarSide === "right"
              ? "bg-background border-l border-border hover:bg-accent"
              : "bg-background border-r border-border hover:bg-accent"
        }`}
        onMouseDown={resizeStart}
      />
    );
    const sidebar = (
      <div
        class={`w-[${Math.round(sidebarWidth)}px] shrink-0 h-full bg-background text-foreground flex flex-col overflow-hidden`}
      >
        {header}
        {body}
        {modal}
      </div>
    );
    return (
      <div
        class="relative flex flex-row size-full"
        onMouseMove={resizeMove}
        onMouseUp={resizeEnd}
        onKeyDown={(payload) => {
          if (resizing && payload.key === "escape") resizeEnd();
        }}
      >
        {sidebarSide === "left" ? sidebar : null}
        {sidebarSide === "left" ? splitter : null}
        <div class="flex-1 min-w-0 h-full">
          <NativeSlot />
        </div>
        {sidebarSide === "right" ? splitter : null}
        {sidebarSide === "right" ? sidebar : null}
        {resizing ? (
          <div
            class="absolute inset-0 cursor-ew-resize"
            onMouseDown={() => {
              if (!resizeRef.current || Date.now() - resizeRef.current.startedAt > 120) resizeEnd();
            }}
            onMouseMove={resizeMove}
            onMouseUp={resizeEnd}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div class="flex flex-col h-full bg-background text-foreground">
      {header}
      {body}
      {modal}
    </div>
  );
}

export function PagePanel(props: {}, cx: ViewContext<{}>) {
  return BoostsPanel(props, cx);
}
