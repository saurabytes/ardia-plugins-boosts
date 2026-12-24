// Boosts panel: site card, boost library, and the CSS-first editor.
// Renders per-window in a native Ardia split pane (ardia://plugin/boosts/panel-…),
// in a popped-out standalone window, in Ardia's dock, or in the page menu popover — never wrapping
// <NativeSlot /> so hovering or updating panel state never touches the webpage.

import type { ViewContext } from "ardia/ui";
import { Canvas, Favicon, Icon, Modal, NativeSlot, TextInput } from "ardia/widgets";
import { readText, writeText } from "ardia/clipboard";
import {
  CSS_PRESETS,
  FONTS,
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
  zapSelector,
  type Boost,
  type Rule,
  type TextCase,
  type Zap,
} from "./boosts.ts";
import { PAGE_WRAP_VERSION, PANEL_WIDTH, tabPanelKey, type PanelStyle } from "./engine.ts";
import { engine, realHost } from "./instance.ts";
import { SLIDER_HEIGHT, SLIDER_WIDTH, clampStep, createThrottle, sliderCommands, valueFromX, type SliderSpec } from "./slider.ts";

type TabLike = { id: string; windowId?: string; url: string; title: string; favicon?: string | null; loading?: boolean; active?: boolean; lastActiveAt?: number };
type PanelProps = { mode?: "split" | "tab" | "dock" | "popout" | "page"; windowId?: string; tabId?: string; mountId?: number };
type BoostChange = Partial<Boost> | ((current: Boost) => Partial<Boost> | null);
type Status = { text: string; kind: "ok" | "error" | "info" };
type Section = "color" | "type" | "zap" | "rules" | "css" | "js" | "settings" | "none";
type SliderField = "hue" | "brightness" | "contrast" | "saturation" | "scale";
type PointerPayload = { x: number; width: number; pressed: boolean; button: string };
type Drag = { boostId: string; field: SliderField; value: number };
type ActiveDrag = Drag & { throttle: ReturnType<typeof createThrottle>; pending: Promise<void>; detached: boolean };

const SLIDERS: Record<SliderField, SliderSpec & { label: string; unit: string }> = {
  hue: { label: "Hue rotate", unit: "°", min: -180, max: 180, step: 1, fallback: 0 },
  brightness: { label: "Brightness", unit: "%", min: 50, max: 150, step: 1, fallback: 100 },
  contrast: { label: "Contrast", unit: "%", min: 50, max: 150, step: 1, fallback: 100 },
  saturation: { label: "Saturation", unit: "%", min: 0, max: 200, step: 1, fallback: 100 },
  scale: { label: "Size", unit: "%", min: 90, max: 150, step: 5, fallback: 100 },
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameZap(a: Zap, b: Zap): boolean {
  return a.selector === b.selector && a.relatedSelector === b.relatedSelector;
}

function shortText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

// The page-menu popover and the static panel page have no mount id to check
// for liveness, so a new view takes over from the previous one of its kind.
const unmountedViewCleanup = new Map<string, () => void>();

// ---------- primitives ----------

function Btn(props: {
  label: string;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  active?: boolean;
  quiet?: boolean;
  disabled?: boolean;
}) {
  if (props.disabled) {
    return <div class="px-2.5 py-1 rounded-lg border border-transparent text-xs font-medium whitespace-nowrap text-muted opacity-40">{props.label}</div>;
  }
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
          class={`flex-1 flex flex-row justify-center px-2 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
            props.value === option.value ? "bg-accent text-accent-foreground font-medium" : "text-muted hover:text-foreground"
          }`}
          onClick={() => props.onPick(option.value)}
        >
          <div class="whitespace-nowrap">{option.label}</div>
        </div>
      ))}
    </div>
  );
}

// A label row (click the value to reset) over −, a draggable track and +.
function SliderRow(props: {
  id: string;
  spec: SliderSpec & { label: string; unit: string };
  value: number;
  onReset: () => void;
  onStep: (delta: number) => void;
  onDown: (payload: PointerPayload) => void;
  onMove: (payload: PointerPayload) => void;
  onUp: (payload: PointerPayload) => void;
}) {
  const { spec } = props;
  const button = "w-6 text-center text-xs py-0.5 rounded-md cursor-pointer text-muted hover:text-foreground hover:bg-surface-hover";
  return (
    <div class="flex flex-col w-full">
      <div class="flex flex-row items-center gap-2">
        <div class="flex-1 min-w-0">
          <div class="text-xs text-foreground truncate">{spec.label}</div>
        </div>
        <div class="text-xs font-medium w-14 text-center rounded-md cursor-pointer hover:bg-surface-hover" onClick={props.onReset}>
          {`${props.value}${spec.unit}`}
        </div>
      </div>
      <div class="flex flex-row items-center justify-center gap-1">
        <div class={button} onClick={() => props.onStep(-spec.step)}>
          −
        </div>
        <Canvas
          key={props.id}
          class={`w-[${SLIDER_WIDTH}px] h-[${SLIDER_HEIGHT}px] shrink-0 cursor-pointer`}
          commands={sliderCommands(props.value, spec)}
          onPointerDown={props.onDown}
          onPointerMove={props.onMove}
          onPointerUp={props.onUp}
        />
        <div class={button} onClick={() => props.onStep(spec.step)}>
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

export default function BoostsPanel(props: PanelProps, cx: ViewContext<PanelProps>) {
  const mode = props.mode ?? "split";
  // Set when the panel belongs to one tab: it only ever shows and edits that tab.
  const ownTabId = (mode === "tab" || mode === "popout") && typeof props.tabId === "string" ? props.tabId : undefined;
  const homeWindow = typeof props.windowId === "string" && props.windowId ? props.windowId : undefined;
  // A tab can be dragged to another window, and its panel goes with it.
  const windowId = (ownTabId === undefined ? undefined : engine.tabById(ownTabId)?.windowId) ?? homeWindow;
  // The dock is shared by all windows, so it has no windowId and follows the
  // active one.
  const isDock = mode === "dock";
  const isInline = mode === "tab";
  const isSide = mode === "split" || isInline || isDock;
  const isPopout = mode === "popout";
  const mountId = typeof props.mountId === "number" ? props.mountId : undefined;
  const isLive = () => mountId === undefined || engine.isMountLive(mountId);
  const watchKey = ownTabId === undefined ? windowId ?? mode : tabPanelKey(ownTabId);
  const [dismissed, setDismissed] = cx.useState<boolean>(false);
  const [boosts, setBoosts] = cx.useState<Boost[]>(() => engine.list());
  const boostsRef = cx.useRef<Boost[]>(boosts);
  boostsRef.current = boosts;
  // The active website for this window (falls back to the last active web tab
  // when the Boosts pane or popped-out window itself has focus).
  const detectTab = (): TabLike | null =>
    (ownTabId === undefined ? engine.resolveTargetTab(windowId) : engine.tabById(ownTabId)) as TabLike | null;
  // The pick this panel should show. A tab's own panel ignores other tabs' picks.
  const pendingPick = () => {
    const pending = engine.pendingPick();
    return pending && (ownTabId === undefined || pending.tabId === ownTabId) ? pending : null;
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
  const setTabIfChanged = (next: TabLike | null, currentBoosts: Boost[] = boostsRef.current) => {
    // Always keep tabRef fresh so actions (e.g. "Boost this site") use the
    // exact current URL, but skip React/GPUI re-renders on same-host SPA route
    // or title changes where the panel's site host & matching boosts are identical.
    tabRef.current = next;
    const nextKey = tabRenderKey(next, currentBoosts);
    if (nextKey !== tabKeyRef.current) {
      tabKeyRef.current = nextKey;
      setTabState(next);
    }
    refreshZapCheck();
  };
  const initialSelected =
    (tab && isWebUrl(tab.url) ? primaryBoostForUrl(boosts, tab.url) : null) ??
    boosts[0] ??
    null;
  const [selectedId, setSelectedId] = cx.useState<string>(initialSelected?.id ?? "");
  const [selectedRule, setSelectedRule] = cx.useState<number>(-1);
  const [search, setSearch] = cx.useState<string>("");
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const [picking, setPickingState] = cx.useState<"zap" | "style" | "copy" | null>(null);
  const pickingRef = cx.useRef<"zap" | "style" | "copy" | null>(picking);
  const setPicking = (next: "zap" | "style" | "copy" | null) => {
    if (pickingRef.current === next) return;
    pickingRef.current = next;
    setPickingState(next);
    refreshZapCheck();
  };
  const [confirmDelete, setConfirmDelete] = cx.useState<boolean>(false);
  const [nameDraft, setNameDraft] = cx.useState<string>(initialSelected?.name ?? "");
  const [patternDraft, setPatternDraft] = cx.useState<string>(initialSelected?.matches[0] ?? "");
  const [hexDraft, setHexDraft] = cx.useState<string>(initialSelected?.tint ?? "");
  const [declDraft, setDeclDraft] = cx.useState<string>("");
  const [dirDraft, setDirDraft] = cx.useState<string>(() => engine.dir());
  const [listOpen, setListOpen] = cx.useState<boolean>(false);
  const [editorOpen, setEditorOpenState] = cx.useState<boolean>(false);
  const editorOpenRef = cx.useRef<boolean>(editorOpen);
  const [openSection, setOpenSectionState] = cx.useState<Section>("color");
  const openSectionRef = cx.useRef<Section>(openSection);
  const [view, setViewState] = cx.useState<"main" | "settings">("main");
  const viewRef = cx.useRef<"main" | "settings">(view);
  const [problems, setProblems] = cx.useState<string[]>(() => engine.problems());
  const problemsRef = cx.useRef<string>(JSON.stringify(problems));
  const [drag, setDrag] = cx.useState<Drag | null>(null);
  const dragRef = cx.useRef<ActiveDrag | null>(null);
  const [zapInfo, setZapInfoState] = cx.useState<{ boostId: string; counts: Record<string, number> } | null>(null);
  const zapShownRef = cx.useRef<boolean>(false);
  const zapKeyRef = cx.useRef<string>("");
  const zapSeqRef = cx.useRef<number>(0);
  const zapTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sidebarSide, setSidebarSideState] = cx.useState<"left" | "right">(() => engine.sidebarSide());
  const [panelWidth, setPanelWidthState] = cx.useState<number>(() => engine.panelWidth());
  const panelWidthRef = cx.useRef<number>(panelWidth);
  const resizeRef = cx.useRef<{ x: number; width: number; startedAt: number; shownAt: number } | null>(null);
  const [resizing, setResizing] = cx.useState<boolean>(false);
  const [, setPanelStyleState] = cx.useState<PanelStyle>(() => engine.panelStyle());
  const wired = cx.useRef<boolean>(false);
  const wiringGen = cx.useRef<number>(0);
  const statusTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pickAppliedOffRef = cx.useRef<(() => void) | null>(null);
  const pickDoneOffRef = cx.useRef<(() => void) | null>(null);
  const boostsChangedOffRef = cx.useRef<(() => void) | null>(null);
  const tabEventOffRef = cx.useRef<(() => void) | null>(null);
  const boostsJson = cx.useRef<string>(JSON.stringify(boosts));
  const selectedRef = cx.useRef<string>(initialSelected?.id ?? "");
  const watchedIdRef = cx.useRef<string | null>(null);
  const lastLiveAtRef = cx.useRef<number>(0);
  const [watchMode, setWatchModeState] = cx.useState<boolean>(() => engine.watchMode());

  const selected = boosts.find((boost) => boost.id === selectedId) ?? null;
  const tabHost = tab && isWebUrl(tab.url) ? hostOf(tab.url) : "";
  const siteBoosts = tab && isWebUrl(tab.url) ? boostsForUrl(boosts, tab.url) : [];
  const activeSiteBoost = (selected && siteBoosts.some((b) => b.id === selected.id) ? selected : siteBoosts[0]) ?? null;
  const activeWatchBoost = activeSiteBoost ?? selected ?? null;
  const allOff = engine.settings().allOff === true;
  const onCount = boosts.filter((boost) => boost.enabled).length;
  watchedIdRef.current = activeWatchBoost?.id ?? null;
  if ((isSide || isPopout) && isLive()) {
    engine.setWatchedBoost(!dismissed && watchMode ? watchedIdRef.current : null, watchKey);
  }

  const cleanupTimers = () => {
    wiringGen.current += 1;
    // A drag cut off by closing the view still saves its last value.
    const dragging = dragRef.current;
    if (dragging) {
      dragRef.current = null;
      dragging.detached = true;
      dragging.throttle.finish();
    }
    if (zapTimer.current) {
      clearTimeout(zapTimer.current);
      zapTimer.current = null;
    }
    if (statusTimer.current) {
      clearTimeout(statusTimer.current);
      statusTimer.current = null;
    }
    if (pickAppliedOffRef.current) {
      pickAppliedOffRef.current();
      pickAppliedOffRef.current = null;
    }
    if (pickDoneOffRef.current) {
      pickDoneOffRef.current();
      pickDoneOffRef.current = null;
    }
    if (boostsChangedOffRef.current) {
      boostsChangedOffRef.current();
      boostsChangedOffRef.current = null;
    }
    if (tabEventOffRef.current) {
      tabEventOffRef.current();
      tabEventOffRef.current = null;
    }
  };

  const clearStatus = () => {
    if (statusTimer.current) {
      clearTimeout(statusTimer.current);
      statusTimer.current = null;
    }
    setStatus({ text: "", kind: "info" });
  };

  const say = (text: string, kind: Status["kind"] = "ok") => {
    setStatus({ text, kind });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    const gen = wiringGen.current;
    statusTimer.current = setTimeout(() => {
      statusTimer.current = null;
      if (gen !== wiringGen.current) return;
      if (!isLive()) {
        cleanupTimers();
        return;
      }
      setStatus({ text: "", kind: "info" });
    }, kind === "error" ? 12000 : 5000);
  };

  // Asks the page which zaps still match anything. Runs from events only, and
  // only asks again when what is on screen or on the page has changed.
  const refreshZapCheck = () => {
    const visible = viewRef.current === "main" && editorOpenRef.current && openSectionRef.current === "zap" && !pickingRef.current;
    const boost = visible ? boostsRef.current.find((entry) => entry.id === selectedRef.current) : undefined;
    const current = tabRef.current;
    const url =
      boost && boost.zaps.length > 0 && current && !current.loading && isWebUrl(current.url) && boostsForUrl([boost], current.url).length > 0
        ? current.url
        : "";
    const key = boost && url ? JSON.stringify([boost.id, current?.id, url, boost.zaps.map(zapSelector)]) : "";
    if (key === zapKeyRef.current) return;
    zapKeyRef.current = key;
    zapSeqRef.current += 1;
    if (zapTimer.current) clearTimeout(zapTimer.current);
    zapTimer.current = null;
    if (zapShownRef.current) {
      zapShownRef.current = false;
      setZapInfoState(null);
    }
    if (!boost || !url) return;
    const seq = zapSeqRef.current;
    const gen = wiringGen.current;
    const boostId = boost.id;
    const stale = () => seq !== zapSeqRef.current || gen !== wiringGen.current || !isLive();
    const ask = async (again: boolean): Promise<void> => {
      const counts = await engine.checkZaps(boostId, url).catch(() => null);
      if (stale()) return;
      if (!counts) {
        // The page may still be loading, so the next tab event asks again.
        zapKeyRef.current = "";
        return;
      }
      // Many apps draw their content after the page loads, so a zap that
      // matches nothing is only reported once a second look agrees.
      if (!again && Object.values(counts).includes(0)) {
        zapTimer.current = setTimeout(() => {
          zapTimer.current = null;
          if (!stale()) void ask(true);
        }, 2500);
        return;
      }
      zapShownRef.current = true;
      setZapInfoState({ boostId, counts });
    };
    void ask(false);
  };

  const setEditorOpen = (next: boolean) => {
    editorOpenRef.current = next;
    setEditorOpenState(next);
    refreshZapCheck();
  };
  const setOpenSection = (next: Section) => {
    endDrag();
    openSectionRef.current = next;
    setOpenSectionState(next);
    refreshZapCheck();
  };
  const toggleSection = (section: Section) => setOpenSection(openSection === section ? "none" : section);
  const setView = (next: "main" | "settings") => {
    endDrag();
    viewRef.current = next;
    setViewState(next);
    refreshZapCheck();
  };

  const syncProblems = () => {
    const next = engine.problems();
    const serialized = JSON.stringify(next);
    if (serialized === problemsRef.current) return;
    problemsRef.current = serialized;
    setProblems(next);
  };

  const endDrag = () => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = null;
    active.throttle.finish();
    const gen = wiringGen.current;
    // Keep showing the dragged value until the last save is in.
    void active.pending.then(() => {
      if (!dragRef.current && gen === wiringGen.current && isLive()) setDrag(null);
    });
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
    endDrag();
    selectedRef.current = boost?.id ?? "";
    setSelectedId(boost?.id ?? "");
    syncDrafts(boost);
    refreshZapCheck();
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
    const pending = pendingPick();
    setPicking(pending ? pending.mode : null);
    if (!keepSelection || !list.some((boost) => boost.id === selectedRef.current)) {
      const primary = currentTab && isWebUrl(currentTab.url) ? primaryBoostForUrl(list, currentTab.url) : null;
      selectBoost(primary ?? list[0] ?? null);
    }
    syncProblems();
    refreshZapCheck();
  };

  // Every change is applied to the boost's current files, not to the copy this
  // panel last drew, so edits made in another editor are kept.
  const commit = async (boostId: string, change: BoostChange, success?: string | ((boost: Boost) => string)) => {
    try {
      const result = await engine.edit(boostId, change);
      refreshList(engine.list());
      selectedRef.current = result.boost.id;
      setSelectedId(result.boost.id);
      syncDraftsKeepRule(result.boost);
      if (result.errors.length > 0) say(result.errors[0], "error");
      else if (success) say(typeof success === "string" ? success : success(result.boost));
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  const update = (change: BoostChange, success?: string | ((boost: Boost) => string)) => {
    if (selected) void commit(selected.id, change, success);
  };

  const toggleEnabled = (boost: Boost) =>
    void commit(
      boost.id,
      (current) => ({ enabled: !current.enabled }),
      (next) => (next.enabled ? `${next.name} is on.` : `${next.name} is off.`),
    );

  // Rules can move when boost.json is edited by hand, so match on the selector.
  const ruleIndex = (current: Boost, target: Rule) => {
    if (current.rules[selectedRule]?.selector === target.selector) return selectedRule;
    const index = current.rules.findIndex((entry) => entry.selector === target.selector);
    if (index < 0) throw new Error("That rule is no longer in boost.json.");
    return index;
  };

  const updateRule = (target: Rule, change: (rule: Rule) => Rule) =>
    update((current) => {
      const index = ruleIndex(current, target);
      return { rules: current.rules.map((entry, i) => (i === index ? change(entry) : entry)) };
    });

  // Pasting replaces the whole file, so never do it over an edit this panel
  // has not shown yet.
  const pasteFile = async (field: "css" | "js", success: string) => {
    if (!selected) return;
    const shown = selected;
    try {
      const text = await readText();
      if (!text) {
        say("Clipboard is empty.", "error");
        return;
      }
      const { boost: latest } = await engine.syncBoost(shown.id);
      if (latest[field] !== shown[field]) {
        refreshList(engine.list());
        say(`${field === "css" ? "styles.css" : "script.js"} was edited outside the panel, so it was loaded instead. Paste again to replace it.`, "info");
        return;
      }
      await commit(shown.id, { [field]: text }, success);
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  // Runs a panel move and says why when Ardia refuses it.
  const runPanelAction = async (action: () => Promise<boolean>): Promise<boolean> => {
    let ok = false;
    try {
      ok = await action();
      if (!ok) say(engine.lastPanelError() || "Ardia could not move the Boosts panel.", "error");
    } catch (error) {
      say(errorText(error), "error");
    }
    return ok;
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

  // Wiring: 100% event-driven subscriptions via engine pub/sub (zero timers,
  // zero zombie listeners on ardia/tabs or ardia/extensions, and zero
  // re-renders on same-host SPA route or title updates).
  const ensureWired = () => {
    if (wired.current) return;
    wired.current = true;
    wiringGen.current += 1;
    const gen = wiringGen.current;
    if (mountId === undefined) {
      unmountedViewCleanup.get(mode)?.();
      unmountedViewCleanup.set(mode, cleanupTimers);
    }
    tabEventOffRef.current?.();
    tabEventOffRef.current = engine.onTabEvent((event) => {
      if (gen !== wiringGen.current) return;
      if (!isLive()) {
        cleanupTimers();
        return;
      }
      // Another panel may have switched sides, been resized, or started a pick.
      // A tab's panel takes these on while hidden, so the page is already the
      // right width when its tab is shown.
      setSidebarSideState(engine.sidebarSide());
      if (isInline && !resizeRef.current && panelWidthRef.current !== engine.panelWidth()) {
        panelWidthRef.current = engine.panelWidth();
        setPanelWidthState(panelWidthRef.current);
      }
      if (ownTabId !== undefined) setPicking(pendingPick()?.mode ?? null);
      if (event.kind === "updated") {
        const changedTab = event.tab;
        if (changedTab && typeof changedTab === "object") {
          if (ownTabId === undefined && windowId && windowId !== "__default__" && changedTab.windowId && changedTab.windowId !== windowId) return;
          if (changedTab.id && tabRef.current?.id && changedTab.id !== tabRef.current.id) return;
        }
        if (ownTabId === undefined) {
          setTabIfChanged(detectTab());
          return;
        }
      }
      const next = detectTab();
      const shown = tabKeyRef.current;
      setTabIfChanged(next);
      // A tab's panel keeps the boost picked in it until the tab's site changes.
      if (ownTabId !== undefined && tabKeyRef.current === shown) return;
      if (next && isWebUrl(next.url)) {
        const primary = primaryBoostForUrl(engine.list(), next.url);
        if (primary && primary.id !== selectedRef.current) selectBoost(primary);
      }
    });
    const handlePickApplied = (payload: { mode?: string; boostId?: string; ruleIndex?: number }) => {
      if (gen !== wiringGen.current) return;
      if (!isLive()) {
        cleanupTimers();
        return;
      }
      const list = engine.list();
      refreshList(list);
      // Made in another tab, which has its own panel to show it.
      if (ownTabId !== undefined && !pendingPick()) return;
      if (payload.boostId && list.some((b) => b.id === payload.boostId)) {
        selectedRef.current = payload.boostId;
        setSelectedId(payload.boostId);
      }
      const boost = engine.get(selectedRef.current);
      if (boost) syncDraftsKeepRule(boost);
      setView("main");
      if (payload.mode === "style" || payload.mode === "copy") {
        setPicking(null);
        setSelectedRule(payload.ruleIndex ?? -1);
        setEditorOpen(true);
        setOpenSection("rules");
        say(payload.mode === "copy" ? "Styles copied into its CSS rule — tweak the declarations to override." : "Rule added — add declarations below to style it.");
      } else {
        setEditorOpen(true);
        setOpenSection("zap");
        say("Element hidden. Click more, or Done in the page bar.");
      }
    };
    pickAppliedOffRef.current?.();
    pickAppliedOffRef.current = engine.onPickApplied(handlePickApplied);
    pickDoneOffRef.current?.();
    pickDoneOffRef.current = engine.onPickDone(() => {
      if (gen !== wiringGen.current) return;
      if (!isLive()) {
        cleanupTimers();
        return;
      }
      setPicking(null);
      refreshList(engine.list());
    });
    boostsChangedOffRef.current?.();
    boostsChangedOffRef.current = engine.onBoostsChanged(() => {
      if (gen !== wiringGen.current) return;
      if (!isLive()) {
        cleanupTimers();
        return;
      }
      const latest = engine.list();
      if (JSON.stringify(latest) !== boostsJson.current) {
        refreshList(latest);
      }
      syncProblems();
      announceLiveUpdate();
    });
  };
  if (!dismissed && isLive()) ensureWired();

  const beginPick = async (mode: "zap" | "style" | "copy", target?: Boost | null) => {
    const boost = target ?? selected;
    if (!boost) return;
    try {
      setPicking(mode);
      const { reloaded } = await engine.startPick(boost.id, mode, windowId ?? tabRef.current?.windowId, ownTabId);
      const action = mode === "zap" ? "click elements to hide them" : mode === "copy" ? "click an element to copy its styles" : "click an element to style it";
      say(`${reloaded ? "Reloading the tab — then " : "On the page, "}${action}. ↑ or right-click selects a bigger area.`, "info");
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
    updateRule(rule, (current) => ({ ...current, declarations: upsertDeclaration(current.declarations, declaration) }));
    setDeclDraft("");
  };

  const addDeclarations = (declarations: string[]) => {
    if (!rule) return;
    updateRule(rule, (current) => ({ ...current, declarations: declarations.reduce(upsertDeclaration, current.declarations) }));
  };

  const applyNow = async (ids: string[]) => {
    try {
      const results = [];
      for (const id of ids) results.push(await engine.syncBoost(id));
      refreshList(engine.list());
      const shown = results.find((result) => result.boost.id === selectedRef.current);
      if (shown) syncDraftsKeepRule(shown.boost);
      const script = results.find((result) => result.jsChanged);
      const changed = results.filter((result) => result.changed);
      if (script) say(`${script.boost.name}: reload the tab to run script.js.`, "info");
      else if (changed.length > 0) say(`Applied ${changed.map((result) => result.boost.name).join(", ")}.`);
      else say("Already up to date.");
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  const saveSlider = async (boostId: string, change: BoostChange, field: SliderField, active?: ActiveDrag) => {
    const gen = wiringGen.current;
    const shown = () => !active?.detached && gen === wiringGen.current && isLive();
    try {
      const result = await engine.edit(boostId, change, { merge: field });
      if (!shown()) return;
      refreshList(engine.list());
      if (result.errors.length > 0) say(result.errors[0], "error");
    } catch (error) {
      if (shown()) say(errorText(error), "error");
    }
  };

  const moveDrag = (field: SliderField, payload: PointerPayload) => {
    const active = dragRef.current;
    if (!active || active.field !== field) return;
    const value = valueFromX(payload.x, payload.width, SLIDERS[field]);
    if (value === active.value) return;
    active.value = value;
    setDrag({ boostId: active.boostId, field, value });
    active.throttle.move(value);
  };

  const startDrag = (boost: Boost, field: SliderField, payload: PointerPayload) => {
    if (payload.button !== "left") return;
    endDrag();
    const current = boost[field];
    const active: ActiveDrag = {
      boostId: boost.id,
      field,
      value: current,
      pending: Promise.resolve(),
      detached: false,
      throttle: createThrottle({
        initial: current,
        interval: 80,
        send: (value) => {
          active.pending = saveSlider(boost.id, { [field]: value }, field, active);
        },
        now: () => Date.now(),
        setTimer: (run, ms) => setTimeout(run, ms),
        clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      }),
    };
    dragRef.current = active;
    setDrag({ boostId: boost.id, field, value: current });
    moveDrag(field, payload);
  };

  const slider = (boost: Boost, field: SliderField) => {
    const spec = SLIDERS[field];
    const value = drag && drag.boostId === boost.id && drag.field === field ? drag.value : boost[field];
    return (
      <SliderRow
        key={field}
        id={`slider-${boost.id}-${field}`}
        spec={spec}
        value={value}
        onReset={() => void commit(boost.id, { [field]: spec.fallback })}
        onStep={(delta) => void saveSlider(boost.id, (current) => ({ [field]: clampStep(current[field] + delta, spec) }), field)}
        onDown={(payload) => startDrag(boost, field, payload)}
        onMove={(payload) => {
          // The button was let go where the release never reached us.
          if (payload.pressed === false) {
            if (dragRef.current?.field === field) endDrag();
            return;
          }
          moveDrag(field, payload);
        }}
        onUp={(payload) => {
          if (payload.button !== "left") return;
          moveDrag(field, payload);
          if (dragRef.current?.field === field) endDrag();
        }}
      />
    );
  };

  const boostBadges = (boost: Boost): string[] => [
    ...(boost.css.trim() ? ["CSS"] : []),
    ...(boost.js.trim() ? ["JS"] : []),
    ...(boost.zaps.length > 0 ? [`${boost.zaps.length} zap${boost.zaps.length === 1 ? "" : "s"}`] : []),
    ...(boost.rules.length > 0 ? [`${boost.rules.length} rule${boost.rules.length === 1 ? "" : "s"}`] : []),
  ];

  // While the edge is dragged, a clear layer over the page and panel takes the
  // pointer. It is gone otherwise, so the page gets every event.
  const startResize = (payload: { x: number }) => {
    resizeRef.current = { x: payload.x, width: panelWidthRef.current, startedAt: Date.now(), shownAt: 0 };
    setResizing(true);
  };
  const endResize = () => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    setPanelWidthState(panelWidthRef.current);
    setResizing(false);
    void engine.setPanelWidth(panelWidthRef.current).catch((error) => say(errorText(error), "error"));
    engine.notifyTabEvent({ kind: "updated" });
  };
  // Ardia does not say whether the button is still down, so a release outside
  // the window goes unseen. The next press ends the drag instead.
  const pressResize = () => {
    if (resizeRef.current && Date.now() - resizeRef.current.startedAt > 120) endResize();
  };
  const moveResize = (payload: { x: number }) => {
    const from = resizeRef.current;
    if (!from) return;
    const moved = sidebarSide === "right" ? from.x - payload.x : payload.x - from.x;
    const next = Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, Math.round(from.width + moved)));
    if (next === panelWidthRef.current) return;
    panelWidthRef.current = next;
    // Each new width also resizes the page, so show at most 40 a second.
    if (Date.now() - from.shownAt < 25) return;
    from.shownAt = Date.now();
    setPanelWidthState(next);
  };

  const closeThisPanel = async () => {
    setDismissed(true);
    if (await runPanelAction(() => engine.closePanel(windowId, mountId))) cleanupTimers();
    else setDismissed(false);
  };

  const stepHistory = async (direction: "undo" | "redo") => {
    try {
      const done = await engine[direction]();
      refreshList(engine.list());
      if (!done) {
        say(`Nothing to ${direction}.`, "info");
        return;
      }
      const boost = done.exists ? engine.get(done.boostId) : null;
      if (boost) selectBoost(boost);
      say(`${direction === "undo" ? "Undid" : "Redid"} ${done.what} on ${done.boostName}.${done.needsReload ? " Reload the tab to run the script." : ""}`);
    } catch (error) {
      refreshList(engine.list());
      say(errorText(error), "error");
    }
  };

  const placeControls = (
    <div class="flex flex-row items-center shrink-0">
      {isPopout ? (
        <Btn label="Dock" quiet onClick={() => void runPanelAction(() => engine.dockBack(windowId, ownTabId))} />
      ) : null}
      {isSide ? (
        <Btn
          label={sidebarSide === "right" ? "Left" : "Right"}
          quiet
          onClick={() => {
            const next = sidebarSide === "right" ? "left" : "right";
            setSidebarSideState(next);
            void runPanelAction(() => engine.setSidebarSide(next, windowId)).then((ok) => {
              if (!ok) setSidebarSideState(sidebarSide);
              else engine.notifyTabEvent({ kind: "updated" });
            });
          }}
        />
      ) : null}
      {isSide ? <Btn label="Pop out" quiet onClick={() => void runPanelAction(() => engine.popOut(windowId, ownTabId))} /> : null}
      {isSide || isPopout ? <Btn label="Close" quiet onClick={() => void closeThisPanel()} /> : null}
    </div>
  );

  const header = (
    <div class="shrink-0 bg-surface border-b border-border">
      <div class="flex flex-col gap-1 px-3 py-1.5">
        <div class="flex flex-row items-center gap-1.5">
          <div class="flex-1 min-w-0">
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
                }).catch((error) => say(errorText(error), "error"));
              }}
            />
          </div>
          <div
            class={`p-1 rounded-lg cursor-pointer shrink-0 ${view === "settings" ? "bg-surface-hover" : "hover:bg-surface-hover"}`}
            onClick={() => setView(view === "settings" ? "main" : "settings")}
          >
            <Icon name="gearshape" size={14} color={view === "settings" ? "accent" : "muted"} />
          </div>
        </div>
        <div class="flex flex-row flex-wrap items-center justify-between">
          <div class="flex flex-row items-center shrink-0">
            <Btn label="Undo" quiet disabled={!engine.canUndo()} onClick={() => void stepHistory("undo")} />
            <Btn label="Redo" quiet disabled={!engine.canRedo()} onClick={() => void stepHistory("redo")} />
          </div>
          {placeControls}
        </div>
      </div>
    </div>
  );

  // Pinned under the scrolling body, so a message never pushes content down.
  const messageBar = status.text ? (
    <div class="shrink-0 bg-surface border-t border-border px-3 py-1.5 flex flex-row items-center gap-2">
      <div class={`size-2 rounded-full shrink-0 ${status.kind === "error" ? "bg-danger" : status.kind === "info" ? "bg-accent" : "bg-success"}`} />
      <div class="flex-1 min-w-0">
        <div class={`text-xs w-full ${status.kind === "error" ? "text-danger" : "text-muted"}`}>{status.text}</div>
      </div>
      {status.kind === "error" ? <Btn label="×" quiet onClick={clearStatus} /> : null}
    </div>
  ) : null;

  const problemList =
    problems.length > 0 ? (
      <Card>
        {problems.map((problem) => (
          <div key={problem} class="flex flex-row items-center gap-2">
            <div class="size-2 rounded-full bg-danger shrink-0" />
            <div class="flex-1 min-w-0">
              <div class="text-xs text-danger w-full">{problem}</div>
            </div>
          </div>
        ))}
      </Card>
    ) : null;

  const isSiteBoost = selected !== null && siteBoosts.some((boost) => boost.id === selected.id);
  const zapCounts = selected && zapInfo?.boostId === selected.id ? zapInfo.counts : null;

  const body = (
    <div key="main" class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-3">
      {problemList}
      <div class="flex flex-col gap-2 w-full">
        <SectionTitle title="This site" hint={tabHost} />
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
            <div class="text-xs text-muted w-full">No website is open. Open one to boost it here.</div>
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
                onClick={() => toggleEnabled(boost)}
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
                          void commit(target.id, { tint: null }, "Tint cleared.");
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
                          void commit(target.id, { tint: tint.color, autoText: true }, "Tint applied.");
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
                    void commit(target.id, (current) => shuffleBoost(current, Math.random), "Shuffled tint and font.");
                  }}
                />
              </div>
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn
                  label={picking === "zap" ? "Zapping…" : "Zap element"}
                  primary={picking === "zap"}
                  onClick={() => {
                    const target = activeSiteBoost;
                    selectBoost(target);
                    setOpenSection("zap");
                    void beginPick("zap", target);
                  }}
                />
                <Btn
                  label={picking === "style" ? "Picking…" : "Style element"}
                  primary={picking === "style"}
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
                            : `Opened ${target.name}/styles.css — turn on Live watch or click Apply.`,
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
                    {watchMode ? "Live watch · styles.css updates live" : "Live watch off · Apply after editing"}
                  </div>
                </div>
                <Btn
                  label="Apply"
                  quiet
                  onClick={() => {
                    // Also covers a boost of another site that is open in the editor.
                    const ids = [activeSiteBoost.id];
                    if (editorOpen && selected && selected.id !== activeSiteBoost.id) ids.push(selected.id);
                    void applyNow(ids);
                  }}
                />
                <Switch
                  on={watchMode}
                  onClick={() => {
                    const next = !watchMode;
                    setWatchModeState(next);
                    void engine.setWatchMode(next).then(() => {
                      say(next ? "Live watch on — CSS edits update this page without reload." : "Live watch off.");
                    }).catch((error) => {
                      setWatchModeState(!next);
                      say(errorText(error), "error");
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
              <Switch on={selected.enabled} onClick={() => toggleEnabled(selected)} />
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
            {selected.tint === null && selected.font === "default" && selected.scale === 100 && selected.zaps.length === 0 && selected.rules.length === 0 && !selected.css.trim() && !selected.js.trim() && !selected.invert && selected.hue === 0 && selected.brightness === 100 && selected.contrast === 100 && selected.saturation === 100 && selected.textCase === "none" ? (
              <div class="text-xs text-muted w-full">{isSiteBoost ? "This boost is empty. Start with a tint or font below, or zap or style an element above." : "This boost is empty. Start with a tint or font below."}</div>
            ) : null}
            {isSiteBoost ? null : (
              <div class="flex flex-col gap-2 w-full">
                <SwitchRow label="Enabled" on={selected.enabled} onClick={() => toggleEnabled(selected)} />
                <div class="flex flex-row flex-wrap gap-1.5">
                  <Btn label="Shuffle" onClick={() => update((current) => shuffleBoost(current, Math.random), "Shuffled tint and font.")} />
                </div>
                <div class="text-xs text-muted w-full">{`To zap, style or copy elements, open a page that matches ${selected.matches[0] ?? "this boost"}.`}</div>
                <Divider />
              </div>
            )}

            <Disclosure title="Color" hint={selected.tint ? selected.tint : "tint, contrast, filters"} open={openSection === "color"} onToggle={() => toggleSection("color")}>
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
              <SwitchRow label="Auto text color" hint="Readable text on the tint" on={selected.autoText} onClick={() => update((current) => ({ autoText: !current.autoText }))} />
              <SwitchRow label="Tint Ardia chrome" hint="Sidebar and toolbar follow the tint" on={selected.tintChrome} onClick={() => update((current) => ({ tintChrome: !current.tintChrome }))} />
              <SwitchRow label="Invert lightness" hint="Photos and video keep their colors" on={selected.invert} onClick={() => update((current) => ({ invert: !current.invert }))} />
              {slider(selected, "hue")}
              {slider(selected, "brightness")}
              {slider(selected, "contrast")}
              {slider(selected, "saturation")}
            </Disclosure>

            <Divider />

            <Disclosure title="Type" hint={selected.font !== "default" || selected.scale !== 100 || selected.textCase !== "none" ? `${selected.scale}%` : "font, size, case"} open={openSection === "type"} onToggle={() => toggleSection("type")}>
              <div class="flex flex-row flex-wrap gap-1.5">
                {FONTS.map((font) => (
                  <Btn key={font.id} label={font.label} active={selected.font === font.id} onClick={() => update({ font: font.id })} />
                ))}
              </div>
              {slider(selected, "scale")}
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

            <Disclosure title="Zap & style" hint={selected.zaps.length > 0 ? `${selected.zaps.length} zapped` : "hide/copy elements"} open={openSection === "zap"} onToggle={() => toggleSection("zap")}>
              <div class="text-xs text-muted w-full">Zap hides things like banners on every visit. Copy styles starts a rule from an element's current look.</div>
              {isSiteBoost ? (
                <div class="flex flex-row flex-wrap gap-1.5">
                  <Btn label={picking === "copy" ? "Copying…" : "Copy styles"} primary={picking === "copy"} onClick={() => void beginPick("copy")} />
                </div>
              ) : null}
              {selected.zaps.length > 0 ? (
                <div class="flex flex-col gap-1.5">
                  <div class="text-xs text-muted w-full">Zapped elements — Restore brings one back</div>
                  {selected.zaps.map((zap, index) => (
                    <div key={`${zap.selector}-${index}`} class="flex flex-row items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5">
                      <div class="flex-1 min-w-0">
                        <div class="text-xs truncate">{zap.label}</div>
                        {zapCounts && zapCounts[zapSelector(zap)] === 0 ? <div class="text-xs text-muted w-full">Not found on this page</div> : null}
                      </div>
                      {zap.relatedSelector && zap.relatedCount > 1 ? (
                        <Segmented
                          value={zap.useRelated ? "all" : "one"}
                          options={[
                            { value: "one", label: "This only" },
                            { value: "all", label: `All ×${zap.relatedCount}` },
                          ]}
                          onPick={(value) =>
                            update((current) => ({
                              zaps: current.zaps.map((entry) => (sameZap(entry, zap) ? { ...entry, useRelated: value === "all" } : entry)),
                            }))
                          }
                        />
                      ) : null}
                      <Btn label="Restore" quiet onClick={() => update((current) => ({ zaps: current.zaps.filter((entry) => !sameZap(entry, zap)) }), "Element restored.")} />
                    </div>
                  ))}
                </div>
              ) : (
                <div class="text-xs text-muted w-full">No zapped elements yet.</div>
              )}
            </Disclosure>

            <Divider />

            <Disclosure title="CSS rules" hint={selected.rules.length > 0 ? `${selected.rules.length} rule${selected.rules.length === 1 ? "" : "s"}` : "style picked elements"} open={openSection === "rules"} onToggle={() => toggleSection("rules")}>
              {selected.rules.length === 0 ? (
                <div class="text-xs text-muted w-full">{isSiteBoost ? "No rules yet. Use Style element above to pick one." : "No rules yet."}</div>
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
                            onClick={() => updateRule(rule, (current) => ({ ...current, selector: candidate }))}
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
                          updateRule(rule, (current) => ({
                            ...current,
                            declarations: current.declarations.filter((entry) => entry !== declaration),
                          }))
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
                          addDeclarations(["max-width: 720px !important;", "margin-left: auto !important;", "margin-right: auto !important;"]);
                        }}
                      />
                      <Btn label="Rounded" onClick={() => addDeclaration("border-radius: 12px !important;")} />
                      <Btn
                        label="Flat"
                        onClick={() => {
                          addDeclarations(["box-shadow: none !important;", "border: none !important;"]);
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
                        update((current) => {
                          const index = ruleIndex(current, rule);
                          return { rules: current.rules.filter((_, i) => i !== index) };
                        }, "Rule deleted.");
                        setSelectedRule(-1);
                      }}
                    />
                  </div>
                </div>
              ) : null}
            </Disclosure>

            <Divider />

            <Disclosure title="Custom CSS" hint={selected.css.trim() ? `${selected.css.length} chars` : "styles.css"} open={openSection === "css"} onToggle={() => toggleSection("css")}>
              <div class="text-xs text-muted w-full">
                {watchMode ? "Live watch is on — saving styles.css updates the page." : "Live watch is off — click Apply after editing styles.css."}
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
                {activeSiteBoost ? null : <Btn label="Apply" onClick={() => void applyNow([selected.id])} />}
                <Btn
                  label="Paste"
                  onClick={() => void pasteFile("css", "CSS pasted and applied.")}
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
                          (current) => ({
                            css: hasPreset(current.css, preset.id) ? removePreset(current.css, preset.id) : applyPreset(current.css, preset.id),
                          }),
                          (next) => (hasPreset(next.css, preset.id) ? "Preset added to styles.css." : "Preset removed."),
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            </Disclosure>

            <Divider />

            <Disclosure title="Custom JavaScript" hint={selected.js.trim() ? `${selected.js.length} chars` : "script.js"} open={openSection === "js"} onToggle={() => toggleSection("js")}>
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
                  onClick={() => void pasteFile("js", "JavaScript pasted. Reload the tab to run it.")}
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

            <Divider />

            <Disclosure title="Boost settings" hint="name, site, delete" open={openSection === "settings"} onToggle={() => toggleSection("settings")}>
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
                  update((current) => ({ matches: [value.trim(), ...current.matches.slice(1)] }), "Site pattern updated.");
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
                    (current) => ({
                      matches: [
                        withSubdomains(current.matches[0] ?? "", !isSubdomainPattern(current.matches[0] ?? "")),
                        ...current.matches.slice(1),
                      ],
                    }),
                    "Pattern updated.",
                  )
                }
              />
              <div class="flex flex-row flex-wrap gap-1.5">
                <Btn
                  label="Reload tab"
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
                  {search.trim() ? "No boosts match that filter." : "No boosts yet. Boost this site above to get started."}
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
                  <Switch on={boost.enabled} onClick={() => toggleEnabled(boost)} />
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

    </div>
  );

  const settingsBody = (
    <div key="settings" class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-3">
      {problemList}
      <div class="flex flex-row items-center gap-2 px-0.5 w-full">
        <div class="flex-1 min-w-0">
          <div class="text-sm font-semibold truncate">Settings</div>
        </div>
        <Btn label="Done" quiet onClick={() => setView("main")} />
      </div>
      <div class="flex flex-col gap-2 w-full">
        <SectionTitle title="Panel" hint="how ⇧⌘B opens it" />
        <Card>
          <Segmented
            options={[
              { value: "dock", label: "Dock" },
              ...(engine.canWrapPage() ? [{ value: "tab", label: "This tab only" }] : []),
              { value: "split", label: "Split pane" },
            ]}
            value={engine.panelStyle()}
            onPick={(value) => {
              const style: PanelStyle = value === "split" || value === "tab" ? value : "dock";
              void runPanelAction(() => engine.setPanelStyle(style, windowId, ownTabId)).then(() => setPanelStyleState(engine.panelStyle()));
            }}
          />
          <div class="text-xs text-muted w-full">
            {engine.panelStyle() === "dock"
              ? "Boosts opens in Ardia's dock and the page is never split. The dock shows in every Ardia window and follows the one you are using."
              : engine.panelStyle() === "tab"
                ? "Boosts opens beside the page in the current tab only. Press ⇧⌘B in another tab to open one there. Drag its inner edge to resize it."
                : "Boosts opens as a split pane beside the page. Each Ardia window has its own panel."}
          </div>
          {engine.canWrapPage() ? null : (
            <div class="text-xs text-muted w-full">{`A panel for one tab only, without a split, needs Ardia ${PAGE_WRAP_VERSION} or later.`}</div>
          )}
        </Card>
      </div>

      <div class="flex flex-col gap-2 w-full">
        <SectionTitle title="Folder" hint="plain files, git-friendly" />
        <Card>
          <div class="text-xs font-mono text-muted truncate">{engine.dir()}</div>
          <div class="text-xs text-muted w-full">
            {watchMode
              ? "Each boost is a folder: boost.json + styles.css + script.js. Live watch is on, so saved edits apply right away."
              : "Each boost is a folder: boost.json + styles.css + script.js. After editing a file, click Apply on that boost or turn on Live watch."}
          </div>
          <div class="flex flex-row flex-wrap gap-1.5">
            <Btn
              label="Open folder"
              onClick={() => {
                void realHost.openPath(engine.dir()).catch((error) => say(errorText(error), "error"));
              }}
            />
            <Btn
              label="Rescan"
              onClick={() => {
                void engine
                  .refresh()
                  .then((list) => {
                    refreshList(list);
                    say(`Folder rescanned · ${list.length} boost${list.length === 1 ? "" : "s"}.`);
                  })
                  .catch((error) => say(errorText(error), "error"));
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
          <Divider />
          <div class="text-xs text-muted w-full">
            Close hides the panel (boosts keep applying); ⇧⌘B reopens. Shortcuts: ⌘⌥B toggle this site, ⌘⌥Z undo, ⌘⌥⇧Z redo. Commands: “Boosts: Zap Element”, “Boosts: Style Element”, “Boosts: New Boost”. Plugin Inspector: ⌥⇧⌘P.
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
        message={`“${selected.name}” and its folder (boost.json, styles.css, script.js) will be removed. Undo brings those three files back until Ardia restarts.`}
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

  if (isInline) {
    // The page itself is drawn by NativeSlot, so every path must keep it.
    if (dismissed || !isLive()) {
      return (
        <div class="size-full">
          <NativeSlot />
        </div>
      );
    }
    const onLeft = sidebarSide === "left";
    const panel = (
      <div
        class={`w-[${panelWidth}px] shrink-0 h-full flex flex-col bg-background text-foreground overflow-hidden`}
      >
        {header}
        {view === "settings" ? settingsBody : body}
        {messageBar}
        {modal}
      </div>
    );
    const edge = (
      <div
        class={`w-1.5 shrink-0 h-full cursor-ew-resize border-border hover:bg-accent ${onLeft ? "border-r" : "border-l"} ${resizing ? "bg-accent" : "bg-background"}`}
        onMouseDown={startResize}
      />
    );
    return (
      <div class="relative flex flex-row size-full">
        {onLeft ? panel : null}
        {onLeft ? edge : null}
        <div class="flex-1 min-w-0 h-full">
          <NativeSlot />
        </div>
        {onLeft ? null : edge}
        {onLeft ? null : panel}
        {resizing ? (
          <div class="absolute inset-0 cursor-ew-resize" onMouseDown={pressResize} onMouseMove={moveResize} onMouseUp={endResize} />
        ) : null}
      </div>
    );
  }

  if (dismissed) {
    return <div />;
  }

  return (
    <div class="flex flex-col size-full bg-background text-foreground overflow-hidden">
      {header}
      {view === "settings" ? settingsBody : body}
      {messageBar}
      {modal}
    </div>
  );
}

export function PagePanel(_props: {}, cx: ViewContext<{}>) {
  return BoostsPanel({ mode: "page" }, cx as unknown as ViewContext<PanelProps>);
}

export function PopoutPanel(_props: {}, cx: ViewContext<{}>) {
  return BoostsPanel({ mode: "popout" }, cx as unknown as ViewContext<PanelProps>);
}
