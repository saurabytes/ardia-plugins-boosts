// Site Notes engine: file-backed per-host notes (one <host>.md per site),
// folder watching, panel lifecycle, and pinned-note notifications. All
// host access goes through the Host interface so the engine is testable
// with a fake host (same pattern as Boosts/Clipper).

import {
  LIMITS,
  appendBlock,
  appendQuickAdd,
  filenameForHost,
  hostFromFilename,
  hostOf,
  isWebUrl,
  newNote,
  normalizeHost,
  parseNote,
  resolveForHost,
  sanitizeNote,
  serializeNote,
  sortNotes,
  type NoteResolution,
  type SiteNote,
} from "./notes.ts";

export interface TabLike {
  id: string;
  url: string;
  title: string;
  favicon?: string | null;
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
  activeTab(): TabLike | null;
  listTabs(): TabLike[];
  openTab(url: string): Promise<void>;
  notify(title: string, body: string): Promise<void>;
  registerDock(options: { id: string; title: string; edge: string; view: string }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
}

export interface Settings {
  dir?: string;
  notifyPinned?: boolean;
}

export interface StoredNote extends SiteNote {
  filename: string;
  path: string;
}

const SETTINGS_KEY = "site-notes.settings.v1";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createEngine(host: Host) {
  let settings: Settings = {};
  let dir = "";
  let notes: StoredNote[] = [];
  let problems: string[] = [];
  let watchId: number | null = null;
  let panelHandle: number | null = null;
  let panelOpens = 0;
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let writing = false;
  // tabId + matchedHost pairs already notified, so a pinned note nudges
  // at most once per tab session.
  const notifiedPinned = new Set<string>();

  // The dock is registered at runtime (not in the manifest) so the plugin
  // can close and reopen it: Ardia's dock rails have a collapsed state,
  // but no built-in gesture, menu item, or shortcut toggles it.
  async function openPanel(): Promise<boolean> {
    if (panelHandle !== null) return true;
    try {
      panelHandle = await host.registerDock({ id: "site-notes.dock", title: "Site Notes", edge: "right", view: "src/panel.tsx" });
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

  function defaultDir(): string {
    const paths = host.paths();
    const base = paths.configDir ?? paths.storageDir;
    return `${base.replace(/\/$/, "")}/site-notes`;
  }

  async function loadSettings(): Promise<void> {
    try {
      const raw = await host.storageGet(SETTINGS_KEY);
      settings = raw && typeof raw === "object" ? (raw as Settings) : {};
    } catch {
      settings = {};
    }
    dir = typeof settings.dir === "string" && settings.dir.trim() ? settings.dir.trim().replace(/\/$/, "") : defaultDir();
  }

  async function persistSettings(): Promise<void> {
    await host.storageSet(SETTINGS_KEY, settings);
  }

  async function ensureDir(): Promise<void> {
    try {
      await host.mkdir(dir);
    } catch (error) {
      problems.push(`Could not create notes folder: ${errorText(error)}`);
    }
  }

  function toStored(note: SiteNote): StoredNote {
    const filename = filenameForHost(note.host);
    return { ...note, filename, path: `${dir}/${filename}` };
  }

  async function loadAll(): Promise<void> {
    problems = [];
    const next: StoredNote[] = [];
    let entries: { name: string; kind: string }[] = [];
    try {
      entries = await host.readDir(dir);
    } catch (error) {
      problems.push(`Could not read notes folder: ${errorText(error)}`);
    }
    const files = entries
      .filter((entry) => entry.kind === "file" && entry.name.toLowerCase().endsWith(".md") && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
    const seenHosts = new Set<string>();
    for (const filename of files) {
      const path = `${dir}/${filename}`;
      let text: string;
      try {
        text = await host.readText(path);
      } catch (error) {
        problems.push(`${filename}: could not read (${errorText(error)}) — skipped.`);
        continue;
      }
      const note = parseNote(text, hostFromFilename(filename));
      if (note.host === "unknown-host") {
        problems.push(`${filename}: no usable host in frontmatter or filename — skipped.`);
        continue;
      }
      if (seenHosts.has(note.host)) {
        problems.push(`${filename}: another file already covers ${note.host} — skipped.`);
        continue;
      }
      seenHosts.add(note.host);
      // Keep the actual on-disk filename/path so hand-renamed files
      // still save back where they live.
      next.push({ ...note, filename, path });
      if (next.length >= LIMITS.MAX_NOTES) {
        problems.push(`Note limit reached (${LIMITS.MAX_NOTES}); extra files were skipped.`);
        break;
      }
    }
    notes = sortNotes(next) as StoredNote[];
  }

  function scheduleReload(): void {
    if (writing) return;
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      void refresh();
    }, 300);
  }

  async function startWatching(): Promise<void> {
    if (watchId !== null) {
      host.unwatch(watchId);
      watchId = null;
    }
    try {
      watchId = await host.watch(dir, () => scheduleReload());
    } catch {
      watchId = null;
    }
  }

  async function init(): Promise<{ notes: StoredNote[]; problems: string[] }> {
    await loadSettings();
    await ensureDir();
    await loadAll();
    await startWatching();
    if (!(await openPanel())) {
      problems.push("The Site Notes panel could not be opened. Use the Site Notes: Toggle Panel command to retry.");
    }
    return { notes: list(), problems: [...problems] };
  }

  async function refresh(): Promise<StoredNote[]> {
    await loadAll();
    return list();
  }

  function list(): StoredNote[] {
    return notes.map((note) => ({ ...note }));
  }

  function get(hostOrUrl: string): StoredNote | null {
    const hostName = normalizeHost(hostOrUrl);
    return notes.find((note) => note.host === hostName) ?? null;
  }

  function resolve(hostOrUrl: string): NoteResolution & { stored: StoredNote | null } {
    const resolution = resolveForHost(notes, hostOrUrl);
    return { ...resolution, stored: resolution.note ? get(resolution.matchedHost) : null };
  }

  async function save(note: SiteNote): Promise<StoredNote> {
    const clean = sanitizeNote({ ...note, updatedAt: new Date().toISOString() }, note.host);
    if (clean.host === "unknown-host") throw new Error("Note has no valid host.");
    await ensureDir();
    const existing = get(clean.host);
    const stored: StoredNote = existing
      ? { ...clean, filename: existing.filename, path: existing.path }
      : toStored(clean);
    writing = true;
    try {
      await host.writeText(stored.path, serializeNote(stored));
    } finally {
      writing = false;
    }
    const index = notes.findIndex((entry) => entry.host === stored.host);
    if (index >= 0) notes[index] = stored;
    else notes.push(stored);
    notes = sortNotes(notes) as StoredNote[];
    return { ...stored };
  }

  async function createForHost(hostOrUrl: string, title = ""): Promise<StoredNote> {
    const hostName = normalizeHost(hostOrUrl);
    if (!hostName) throw new Error("Open a website first, then add a note for it.");
    const existing = get(hostName);
    if (existing) return { ...existing };
    return save(newNote(hostName, title));
  }

  async function createForActiveTab(): Promise<StoredNote> {
    const tab = host.activeTab();
    if (!tab || !isWebUrl(tab.url)) throw new Error("Open a website first, then add a note for it.");
    return createForHost(tab.url, tab.title);
  }

  // Quick-add appends one dated bullet, creating the note if needed.
  async function quickAdd(hostOrUrl: string, text: string): Promise<StoredNote> {
    const hostName = normalizeHost(hostOrUrl);
    if (!hostName) throw new Error("Open a website first, then add a note for it.");
    if (!text.trim()) throw new Error("Write something first — the quick-add box is empty.");
    const existing = get(hostName) ?? newNote(hostName);
    return save({ ...existing, body: appendQuickAdd(existing.body, text) });
  }

  async function setBody(hostOrUrl: string, body: string, mode: "replace" | "append" = "replace"): Promise<StoredNote> {
    const hostName = normalizeHost(hostOrUrl);
    if (!hostName) throw new Error("Note has no valid host.");
    const existing = get(hostName) ?? newNote(hostName);
    const nextBody = mode === "append" ? appendBlock(existing.body, body) : body;
    return save({ ...existing, body: nextBody });
  }

  async function setTitle(hostOrUrl: string, title: string): Promise<StoredNote> {
    const existing = get(hostOrUrl);
    if (!existing) throw new Error("Note not found.");
    return save({ ...existing, title });
  }

  async function setPinned(hostOrUrl: string, pinned: boolean): Promise<StoredNote> {
    const existing = get(hostOrUrl);
    if (!existing) throw new Error("Note not found.");
    return save({ ...existing, pinned });
  }

  async function togglePin(hostOrUrl: string): Promise<StoredNote> {
    const existing = get(hostOrUrl);
    if (!existing) throw new Error("Note not found.");
    return setPinned(existing.host, !existing.pinned);
  }

  // Toggle pin for the active tab's resolved note (own or inherited);
  // creates an own note first when the site has none.
  async function togglePinForActiveTab(): Promise<StoredNote> {
    const tab = host.activeTab();
    if (!tab || !isWebUrl(tab.url)) throw new Error("Open a website first, then pin its note.");
    const resolution = resolve(tab.url);
    if (resolution.stored) return togglePin(resolution.stored.host);
    const created = await createForHost(tab.url, tab.title);
    return setPinned(created.host, true);
  }

  async function remove(hostOrUrl: string): Promise<void> {
    const existing = get(hostOrUrl);
    if (!existing) throw new Error("Note not found.");
    notes = notes.filter((entry) => entry.host !== existing.host);
    await host.remove(existing.path);
  }

  async function readRaw(hostOrUrl: string): Promise<string> {
    const existing = get(hostOrUrl);
    if (!existing) throw new Error("Note not found.");
    return host.readText(existing.path);
  }

  async function setDir(nextDir: string): Promise<void> {
    const clean = nextDir.trim().replace(/\/$/, "");
    if (!clean) throw new Error("Folder path is empty.");
    settings = { ...settings, dir: clean };
    dir = clean;
    await persistSettings();
    await ensureDir();
    await loadAll();
    await startWatching();
  }

  async function resetDir(): Promise<void> {
    settings = { ...settings, dir: undefined };
    dir = defaultDir();
    await persistSettings();
    await ensureDir();
    await loadAll();
    await startWatching();
  }

  async function setNotifyPinned(enabled: boolean): Promise<void> {
    settings = { ...settings, notifyPinned: enabled };
    await persistSettings();
    if (!enabled) notifiedPinned.clear();
  }

  // Notify once per tab session when a tab lands on a host with a pinned
  // note (own or inherited). Off unless the setting is on. Returns true
  // when a notification was sent. Tab-close cleanup keeps the set small.
  async function checkPinnedNotify(tab: TabLike | null): Promise<boolean> {
    if (settings.notifyPinned !== true || !tab || !isWebUrl(tab.url)) return false;
    const resolution = resolve(tab.url);
    if (!resolution.stored || !resolution.stored.pinned) return false;
    const key = `${tab.id}|${resolution.matchedHost}`;
    if (notifiedPinned.has(key)) return false;
    notifiedPinned.add(key);
    try {
      await host.notify(
        `Pinned note · ${resolution.matchedHost}`,
        resolution.kind === "inherited"
          ? `Inherited from ${resolution.matchedHost} — open Site Notes to read it.`
          : "Open Site Notes to read it.",
      );
    } catch {
      // Notifications are best-effort.
    }
    return true;
  }

  function onTabClosed(tabId: string): void {
    for (const key of [...notifiedPinned]) {
      if (key.startsWith(`${tabId}|`)) notifiedPinned.delete(key);
    }
  }

  async function openSite(hostOrUrl: string): Promise<void> {
    const hostName = normalizeHost(hostOrUrl);
    if (!hostName) throw new Error("Note has no valid host.");
    await host.openTab(`https://${hostName}`);
  }

  return {
    init,
    refresh,
    list,
    get,
    resolve,
    save,
    createForHost,
    createForActiveTab,
    quickAdd,
    setBody,
    setTitle,
    setPinned,
    togglePin,
    togglePinForActiveTab,
    remove,
    readRaw,
    setDir,
    resetDir,
    setNotifyPinned,
    checkPinnedNotify,
    onTabClosed,
    openSite,
    openPanel,
    closePanel,
    togglePanel,
    panelOpen: () => panelHandle !== null,
    panelOpens: () => panelOpens,
    dir: () => dir,
    defaultDir,
    settings: () => ({ ...settings }),
    problems: () => [...problems],
    activeTab: () => host.activeTab(),
    activeHost: () => {
      const tab = host.activeTab();
      return tab && isWebUrl(tab.url) ? hostOf(tab.url) : "";
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;
