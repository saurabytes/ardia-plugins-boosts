// Clipper engine: capture orchestration and markdown file storage. All
// host access goes through the Host interface so the engine is testable
// with a fake host (same pattern as the Boosts plugin).

import {
  LIMITS,
  buildMarkdown,
  clipFilename,
  hostOf,
  isWebUrl,
  parseFrontmatter,
  patternForHost,
  sanitizeCapture,
  type CaptureMode,
} from "./clip.ts";
import { CAPTURE_CODE, CAPTURE_ID, TOPIC_CAPTURE_START } from "./capture.ts";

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
  paths(): { storageDir: string; pluginDir: string; homeDir: string | null; configDir: string | null };
  readDir(path: string): Promise<{ name: string; kind: string }[]>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  openPath(path: string): Promise<void>;
  registerScript(script: ScriptRegistration): string;
  unregisterScript(id: string): boolean;
  activeTab(): TabLike | null;
  reloadTab(tabId: string): Promise<void>;
  broadcast(topic: string, payload: unknown): number;
  notify(title: string, body: string): Promise<void>;
  registerDock(options: { id: string; title: string; edge: string; view: string }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
}

export interface ClipInfo {
  filename: string;
  path: string;
  title: string;
  url: string;
  source: string;
  clipped: string;
}

export interface SavedClip {
  filename: string;
  path: string;
  title: string;
}

export interface Settings {
  dir?: string;
}

const SETTINGS_KEY = "clipper.settings.v1";
const CAPTURE_TIMEOUT_MS = 180000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createEngine(host: Host) {
  let settings: Settings = {};
  let dir = "";
  let clips: ClipInfo[] = [];
  let problems: string[] = [];
  let panelHandle: number | null = null;
  let panelOpens = 0;
  let pending: { mode: CaptureMode; tabId: string; at: number } | null = null;

  // The dock is registered at runtime (not in the manifest) so the plugin
  // can close and reopen it: Ardia's dock rails have a collapsed state,
  // but no built-in gesture, menu item, or shortcut toggles it.
  async function openPanel(): Promise<boolean> {
    if (panelHandle !== null) return true;
    try {
      panelHandle = await host.registerDock({ id: "clipper.dock", title: "Clipper", edge: "right", view: "src/panel.tsx" });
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
    return openPanel();
  }

  function panelOpen(): boolean {
    return panelHandle !== null;
  }

  function defaultDir(): string {
    const paths = host.paths();
    if (paths.homeDir) return `${paths.homeDir.replace(/\/$/, "")}/Documents/Ardia Clips`;
    const base = paths.configDir ?? paths.storageDir;
    return `${base.replace(/\/$/, "")}/clips`;
  }

  async function loadSettings(): Promise<void> {
    try {
      const raw = await host.storageGet(SETTINGS_KEY);
      settings = raw && typeof raw === "object" ? (raw as Settings) : {};
    } catch {
      settings = {};
    }
    dir = typeof settings.dir === "string" && settings.dir.trim() ? settings.dir.trim() : defaultDir();
  }

  async function persistSettings(): Promise<void> {
    await host.storageSet(SETTINGS_KEY, settings);
  }

  async function ensureDir(): Promise<void> {
    try {
      await host.mkdir(dir);
    } catch (error) {
      problems.push(`Could not create clips folder: ${errorText(error)}`);
    }
  }

  async function listClipFiles(): Promise<string[]> {
    let entries: { name: string; kind: string }[] = [];
    try {
      entries = await host.readDir(dir);
    } catch (error) {
      problems.push(`Could not read clips folder: ${errorText(error)}`);
      return [];
    }
    return entries
      .filter((entry) => entry.kind === "file" && entry.name.toLowerCase().endsWith(".md") && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  }

  async function refresh(): Promise<ClipInfo[]> {
    problems = [];
    const names = (await listClipFiles()).slice(0, LIMITS.MAX_CLIPS_LIST);
    const next: ClipInfo[] = [];
    for (const filename of names) {
      const path = `${dir}/${filename}`;
      let meta: ReturnType<typeof parseFrontmatter> = {};
      try {
        meta = parseFrontmatter(await host.readText(path));
      } catch {
        // Unreadable clip: still list it by filename.
      }
      next.push({
        filename,
        path,
        title: meta.title || filename.replace(/\.md$/i, ""),
        url: meta.url ?? "",
        source: meta.source ?? "",
        clipped: meta.clipped ?? "",
      });
    }
    next.sort((a, b) => (b.clipped || b.filename).localeCompare(a.clipped || a.filename));
    clips = next;
    return clips;
  }

  async function init(): Promise<{ clips: ClipInfo[]; problems: string[] }> {
    await loadSettings();
    await ensureDir();
    await refresh();
    if (!(await openPanel())) {
      problems.push("Could not open the Clipper panel dock.");
    }
    return { clips, problems: [...problems] };
  }

  async function setDir(path: string): Promise<void> {
    const clean = path.trim();
    if (!clean) throw new Error("Folder path is empty.");
    settings = { ...settings, dir: clean };
    dir = clean;
    await persistSettings();
    await ensureDir();
    await refresh();
  }

  async function resetDir(): Promise<void> {
    settings = { ...settings, dir: undefined };
    dir = defaultDir();
    await persistSettings();
    await ensureDir();
    await refresh();
  }

  // Register the capture script for the active tab's site and reload the
  // tab (runtime scripts apply on navigation only). The script announces
  // itself with "clipper:capture-ready"; main.ts answers with the start
  // message, and the script also self-captures on a fallback timer.
  async function startCapture(mode: CaptureMode): Promise<{ tabId: string; host: string }> {
    const tab = host.activeTab();
    if (!tab || !isWebUrl(tab.url)) throw new Error("Open a website first, then clip it.");
    pending = { mode, tabId: tab.id, at: Date.now() };
    host.registerScript({
      id: CAPTURE_ID,
      matches: [patternForHost(hostOf(tab.url))],
      excludeMatches: [],
      code: CAPTURE_CODE,
      runAt: "document_idle",
      world: "ISOLATED",
      allFrames: false,
    });
    host.broadcast(TOPIC_CAPTURE_START, { mode });
    await host.reloadTab(tab.id);
    return { tabId: tab.id, host: hostOf(tab.url) };
  }

  function pendingCapture(): { mode: CaptureMode; tabId: string; at: number } | null {
    if (pending && Date.now() - pending.at > CAPTURE_TIMEOUT_MS) pending = null;
    return pending;
  }

  function stopCapture(): void {
    pending = null;
    try {
      host.unregisterScript(CAPTURE_ID);
    } catch {
      // Capture script may already be gone.
    }
  }

  async function handleCaptured(raw: unknown): Promise<SavedClip> {
    const capture = sanitizeCapture(raw);
    if (!isWebUrl(capture.url)) throw new Error("Capture did not include a web page URL.");
    const now = new Date();
    const markdown = buildMarkdown(capture, now.toISOString());
    const existing = new Set(await listClipFiles());
    const filename = clipFilename(now, capture.title || hostOf(capture.url), existing);
    await ensureDir();
    const path = `${dir}/${filename}`;
    await host.writeText(path, markdown);
    stopCapture();
    await refresh();
    return { filename, path, title: capture.title || filename };
  }

  async function readClip(filename: string): Promise<string> {
    return host.readText(`${dir}/${filename}`);
  }

  return {
    init,
    refresh,
    list: () => clips,
    problems: () => [...problems],
    dir: () => dir,
    defaultDir,
    setDir,
    resetDir,
    startCapture,
    pendingCapture,
    stopCapture,
    handleCaptured,
    readClip,
    openPanel,
    closePanel,
    togglePanel,
    panelOpen,
    panelOpens: () => panelOpens,
  };
}
