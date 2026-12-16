// Reader engine: owns the reading session lifecycle — extractor script
// registration, overlay slot, bridge message handling, and cleanup on
// toggle-off / navigation / tab switch. All host access goes through the
// Host interface so the engine is testable with a fake host.

import {
  blocksFromTree,
  hostOf,
  isWebUrl,
  patternForUrl,
  pickContainer,
  sanitizeArticle,
  sanitizeTree,
  type Article,
  type NodeTree,
} from "./extract.ts";
import { EXTRACTOR_CODE, EXTRACTOR_ID, TOPIC_PICK } from "./extractor.ts";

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
  registerScript(script: ScriptRegistration): string;
  unregisterScript(id: string): boolean;
  activeTab(): TabLike | null;
  reloadTab(tabId: string): Promise<void>;
  broadcast(topic: string, payload: unknown): number;
  notify(title: string, body: string): Promise<void>;
  registerSlot(options: { slot: string; view: string; export?: string; props?: unknown }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
}

export type ReaderStatus = "idle" | "loading" | "ready" | "error";

export interface ReaderState {
  status: ReaderStatus;
  article: Article | null;
  error: string;
  fontSize: FontSize;
  host: string;
}

export type FontSize = "S" | "M" | "L";

interface Session {
  tabId: string;
  url: string;
  pattern: string;
  status: ReaderStatus;
  article: Article | null;
  error: string;
  tree: NodeTree | null;
  title: string;
  byline: string;
  overlayHandle: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface EngineOptions {
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 12000;

export function createEngine(host: Host, options: EngineOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let session: Session | null = null;
  let fontSize: FontSize = "M";

  function getState(): ReaderState {
    if (!session) return { status: "idle", article: null, error: "", fontSize, host: "" };
    return {
      status: session.status,
      article: session.article,
      error: session.error,
      fontSize,
      host: hostOf(session.url),
    };
  }

  function setFontSize(size: FontSize): void {
    fontSize = size;
  }

  function isActive(): boolean {
    return session !== null;
  }

  function clearTimer(): void {
    if (session?.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
  }

  function unregisterScript(): void {
    try {
      host.unregisterScript(EXTRACTOR_ID);
    } catch {
      // Script may already be gone.
    }
  }

  async function close(): Promise<void> {
    if (!session) return;
    const closing = session;
    session = null;
    if (closing.timer) clearTimeout(closing.timer);
    unregisterScript();
    if (closing.overlayHandle !== null) {
      try {
        await host.unregisterMount(closing.overlayHandle);
      } catch {
        // Overlay may already be gone.
      }
    }
  }

  function fail(message: string): void {
    if (!session) return;
    clearTimer();
    unregisterScript();
    session.status = "error";
    session.error = message;
    session.article = null;
  }

  async function start(tab: TabLike): Promise<boolean> {
    const pattern = patternForUrl(tab.url);
    if (!pattern) return false;
    await close();
    session = {
      tabId: tab.id,
      url: tab.url,
      pattern,
      status: "loading",
      article: null,
      error: "",
      tree: null,
      title: "",
      byline: "",
      overlayHandle: null,
      timer: null,
    };
    try {
      host.registerScript({
        id: EXTRACTOR_ID,
        matches: [pattern],
        excludeMatches: [],
        code: EXTRACTOR_CODE,
        runAt: "document_idle",
        world: "ISOLATED",
        allFrames: false,
      });
    } catch {
      fail("Reader couldn't register its extractor on this page.");
      return true;
    }
    session.timer = setTimeout(() => {
      if (session && session.status === "loading") {
        fail("Couldn't find an article on this page.");
      }
    }, timeoutMs);
    try {
      session.overlayHandle = await host.registerSlot({
        slot: "content.overlay",
        view: "src/panel.tsx",
        export: "default",
        props: {},
      });
    } catch {
      fail("Reader couldn't open its overlay.");
      return true;
    }
    // Runtime scripts apply on navigation only, so reload the tab to run
    // the extractor on the current page.
    await host.reloadTab(tab.id);
    return true;
  }

  async function toggleForActiveTab(): Promise<"opened" | "closed" | "unavailable"> {
    const tab = host.activeTab();
    if (!tab || !isWebUrl(tab.url)) return "unavailable";
    if (session && session.tabId === tab.id) {
      await close();
      return "closed";
    }
    const started = await start(tab);
    return started ? "opened" : "unavailable";
  }

  // Bridge: the extractor sends its simplified DOM tree. Score it here
  // (pure logic) and ask the script to walk the winning container.
  function handleTree(payload: unknown): void {
    if (!session || session.status !== "loading") return;
    const record = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
    session.title = typeof record.title === "string" ? record.title : "";
    session.byline = typeof record.byline === "string" ? record.byline : "";
    const tree = sanitizeTree(record.tree);
    session.tree = tree;
    if (!tree) {
      fail("Couldn't find an article on this page.");
      return;
    }
    const picked = pickContainer(tree);
    if (!picked) {
      fail("Couldn't find an article on this page.");
      return;
    }
    host.broadcast(TOPIC_PICK, { path: picked.path });
  }

  // Bridge: the extractor sends the picked container's blocks.
  function handleArticle(payload: unknown): void {
    if (!session || session.status !== "loading") return;
    const article = sanitizeArticle(payload);
    if (!article.title) article.title = session.title;
    if (!article.byline) article.byline = session.byline;
    if (article.blocks.length === 0 && session.tree) {
      // The live DOM walk came back empty (huge page, path drift) — fall
      // back to deriving blocks from the tree we already scored.
      const picked = pickContainer(session.tree);
      if (picked) article.blocks = blocksFromTree(picked.node);
    }
    clearTimer();
    unregisterScript();
    if (article.blocks.length === 0) {
      session.status = "error";
      session.error = "Couldn't find an article on this page.";
      session.article = null;
      return;
    }
    session.article = article;
    session.status = "ready";
    session.error = "";
  }

  // Tab lifecycle: navigating the reading tab away, closing it, or
  // switching to another tab ends the session (the overlay is window-wide,
  // so it must not linger over other pages).
  function onTabUpdated(tab: TabLike | null): void {
    if (!session || !tab) return;
    if (tab.id === session.tabId && tab.url !== session.url) {
      void close();
    }
  }

  function onActiveTabChanged(tab: TabLike | null): void {
    if (!session) return;
    if (!tab || tab.id !== session.tabId) {
      void close();
    }
  }

  function onTabClosed(tabId: string): void {
    if (session && session.tabId === tabId) {
      void close();
    }
  }

  return {
    getState,
    setFontSize,
    isActive,
    start,
    close,
    toggleForActiveTab,
    handleTree,
    handleArticle,
    onTabUpdated,
    onActiveTabChanged,
    onTabClosed,
  };
}
