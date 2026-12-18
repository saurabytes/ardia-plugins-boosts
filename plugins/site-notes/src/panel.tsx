// Site Notes panel: this-site note card, quick-add editor with a rendered
// preview, the all-notes list, and folder settings. Notes are plain
// markdown files on disk (<host>.md); every control writes through the
// engine, and external edits flow back via the folder watch + a poll.
//
// Editing model: Ardia's TextInput is single-line only, so long-form
// editing happens in the user's editor (Edit file) or via clipboard
// paste; the panel adds dated one-line bullets and previews the result
// with the native Markdown widget ({ source: string }, 256 KiB cap —
// note bodies are capped well below that).

import type { ViewContext } from "ardia/ui";
import { Favicon, LiquidGlass, Markdown, Modal, TextInput } from "ardia/widgets";
import { active, activeChanged, updated } from "ardia/tabs";
import { readText, writeText } from "ardia/clipboard";
import {
  LIMITS,
  isWebUrl,
  normalizeHost,
  previewText,
  resolveForHost,
  searchNotes,
  serializeNote,
} from "./notes.ts";
import { engine, realHost } from "./instance.ts";
import type { StoredNote } from "./engine.ts";

type TabLike = { id: string; url: string; title: string; favicon?: string | null; loading?: boolean };
type Status = { text: string; kind: "ok" | "error" | "info" };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortDate(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ---------- primitives (Boosts v0.1.2 visual language) ----------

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
        <div class="text-xs text-foreground w-full">{props.label}</div>
        {props.hint ? <div class="text-xs text-muted w-full truncate">{props.hint}</div> : null}
      </div>
      <Switch on={props.on} onClick={props.onClick} />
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

// ---------- panel ----------

export default function SiteNotesPanel(_props: {}, cx: ViewContext<{}>) {
  const [notes, setNotes] = cx.useState<StoredNote[]>([]);
  const [tab, setTab] = cx.useState<TabLike | null>(() => active());
  const [selectedHost, setSelectedHost] = cx.useState<string>("");
  const [search, setSearch] = cx.useState<string>("");
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const [confirmDelete, setConfirmDelete] = cx.useState<boolean>(false);
  const [quickDraft, setQuickDraft] = cx.useState<string>("");
  const [titleDraft, setTitleDraft] = cx.useState<string>("");
  const [dirDraft, setDirDraft] = cx.useState<string>("");
  const wired = cx.useRef<boolean>(false);
  const wiringGen = cx.useRef<number>(0);
  const lastTick = cx.useRef<number>(0);
  const intervalId = cx.useRef<ReturnType<typeof setInterval> | null>(null);
  const statusTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const notesJson = cx.useRef<string>("");
  const selectedRef = cx.useRef<string>("");
  const openCountRef = cx.useRef<number>(-1);
  const lastHostRef = cx.useRef<string>("");

  const tabHost = tab && isWebUrl(tab.url) ? normalizeHost(tab.url) : "";
  const resolution = tabHost ? resolveForHost(notes, tabHost) : { kind: "none" as const, note: null, forHost: "", matchedHost: "" };
  const selected = notes.find((note) => note.host === selectedHost) ?? null;
  const pinnedCount = notes.filter((note) => note.pinned).length;
  const notifyPinned = engine.settings().notifyPinned === true;
  const isDefaultDir = engine.dir() === engine.defaultDir();

  const say = (text: string, kind: Status["kind"] = "ok") => {
    setStatus({ text, kind });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus({ text: "", kind: "info" }), kind === "error" ? 9000 : 5000);
  };

  const selectNote = (note: StoredNote | null) => {
    selectedRef.current = note?.host ?? "";
    setSelectedHost(note?.host ?? "");
    setTitleDraft(note?.title ?? "");
    setQuickDraft("");
  };

  const refreshList = (list: StoredNote[], keepSelection = true) => {
    notesJson.current = JSON.stringify(list);
    setNotes(list);
    const currentTab = active();
    setTab(currentTab);
    const current = list.find((note) => note.host === selectedRef.current) ?? null;
    if (current) {
      // Keep title draft in sync only when it still shows the old title.
      setTitleDraft((previous) => (previous === "" || previous === current.title ? current.title : previous));
    } else if (!keepSelection || selectedRef.current) {
      const host = currentTab && isWebUrl(currentTab.url) ? normalizeHost(currentTab.url) : "";
      const resolved = host ? resolveForHost(list, host) : null;
      const next = resolved?.note ? (list.find((note) => note.host === resolved.matchedHost) ?? null) : null;
      selectNote(next);
    }
  };

  const afterChange = (message?: string) => {
    refreshList(engine.list());
    if (message) say(message);
  };

  // Wiring: subscriptions + poll. A dock close/reopen cycle can leave a
  // previous wiring dead while the view instance survives, so wiring is
  // re-established whenever the poll tick goes stale. Handlers from older
  // generations no-op via the generation guard (Clipper pattern).
  const ensureWired = () => {
    if (wired.current && Date.now() - lastTick.current < 4500) return;
    wired.current = true;
    lastTick.current = Date.now();
    wiringGen.current += 1;
    const gen = wiringGen.current;
    if (intervalId.current) clearInterval(intervalId.current);
    void engine
      .refresh()
      .then((list) => refreshList(list, false))
      .catch((error) => say(errorText(error), "error"));
    setDirDraft(engine.dir());
    activeChanged.on((next: TabLike | null) => {
      if (gen !== wiringGen.current) return;
      setTab(next);
    });
    updated.on(() => {
      if (gen !== wiringGen.current) return;
      setTab(active());
    });
    intervalId.current = setInterval(() => {
      if (gen !== wiringGen.current) return;
      lastTick.current = Date.now();
      void engine.refresh().then((list) => {
        if (JSON.stringify(list) !== notesJson.current) refreshList(list);
        const currentTab = active();
        setTab((previous) => (previous?.url === currentTab?.url && previous?.id === currentTab?.id ? previous : currentTab));
      });
    }, 2000);
  };
  ensureWired();

  // Auto-select: follow the open website. Driven from render so it works
  // on (re)mount and after close/reopen cycles, not only while the poll
  // happens to be alive. Manual selection on the same site is kept until
  // the panel reopens or the site changes (Boosts pattern).
  {
    const opens = engine.panelOpens();
    const hostChanged = tabHost !== lastHostRef.current;
    const reopened = opens !== openCountRef.current;
    if (reopened || hostChanged) {
      openCountRef.current = opens;
      lastHostRef.current = tabHost;
      if (tabHost) {
        const resolved = resolveForHost(notes, tabHost);
        const next = resolved.note ? (notes.find((note) => note.host === resolved.matchedHost) ?? null) : null;
        if ((next?.host ?? "") !== selectedRef.current) {
          setTimeout(() => selectNote(next), 0);
        }
      }
    }
  }

  const filtered = searchNotes(notes, search);

  // The note quick-add writes to: the selected note when one is shown,
  // otherwise this site's own note (created on first add).
  const quickTargetHost = selected?.host ?? tabHost;

  const submitQuickAdd = async (value: string) => {
    if (!quickTargetHost) {
      say("Open a website first, then add a note for it.", "error");
      return;
    }
    try {
      const note = await engine.quickAdd(quickTargetHost, value);
      setQuickDraft("");
      refreshList(engine.list());
      selectNote(engine.get(note.host));
      say(`Added to ${note.host}.`);
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  const pasteInto = async (mode: "replace" | "append") => {
    if (!selected) return;
    try {
      const text = await readText();
      if (!text.trim()) {
        say("Clipboard is empty.", "error");
        return;
      }
      await engine.setBody(selected.host, text, mode);
      afterChange(mode === "replace" ? "Note replaced from clipboard." : "Clipboard appended to the note.");
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  const stateLabel =
    resolution.kind === "own"
      ? "Own note for this site"
      : resolution.kind === "inherited"
        ? `Inherited from ${resolution.matchedHost}`
        : "No note yet";

  const modal =
    confirmDelete && selected ? (
      <Modal
        open={true}
        title="Delete this note?"
        message={`“${selected.title}” (${selected.filename}) will be removed from the notes folder. This cannot be undone from the panel.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        destructive={true}
        onConfirm={() => {
          const host = selected.host;
          setConfirmDelete(false);
          void engine
            .remove(host)
            .then(() => {
              selectNote(null);
              afterChange("Note deleted.");
            })
            .catch((error) => say(errorText(error), "error"));
        }}
        onCancel={() => setConfirmDelete(false)}
        onDismiss={() => setConfirmDelete(false)}
      />
    ) : null;

  return (
    <div class="flex flex-col h-full bg-background text-foreground">
      <div class="relative shrink-0">
        <LiquidGlass radius={0} />
        <div class="relative flex flex-col gap-2 px-3 py-2 border-b border-border">
          <div class="flex flex-row items-center gap-2">
            <div class="flex flex-col flex-1 min-w-0">
              <div class="text-base font-semibold whitespace-nowrap">Site Notes</div>
              <div class="text-xs text-muted whitespace-nowrap truncate">
                {`${notes.length} note${notes.length === 1 ? "" : "s"}${pinnedCount > 0 ? ` · ${pinnedCount} pinned` : ""} · markdown files`}
              </div>
            </div>
            <Btn label="Close" onClick={() => void engine.closePanel()} />
          </div>
          <TextInput value={search} placeholder="Search notes by site, title, or text…" onChange={(value: string) => setSearch(value)} />
          {status.text ? (
            <div class="flex flex-row items-center gap-2">
              <div class={`size-2 rounded-full shrink-0 ${status.kind === "error" ? "bg-danger" : status.kind === "info" ? "bg-accent" : "bg-success"}`} />
              <div class="flex-1 min-w-0"><div class={`text-xs ${status.kind === "error" ? "text-danger" : "text-muted"}`}>{status.text}</div></div>
            </div>
          ) : null}
        </div>
      </div>

      <div class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-4">
        <div class="flex flex-col gap-2 w-full">
          <SectionTitle title="This site" hint={tabHost || "open a website to note it"} />
          <Card>
            {tab && isWebUrl(tab.url) ? (
              <div class="flex flex-row items-center gap-2">
                <Favicon url={tab.url} favicon={tab.favicon ?? undefined} size={18} />
                <div class="flex flex-col flex-1 min-w-0">
                  <div class="text-sm font-medium truncate">{tabHost}</div>
                  <div class="text-xs text-muted truncate">{tab.title || tab.url}</div>
                </div>
                <Badge label={stateLabel} />
              </div>
            ) : (
              <div class="text-xs text-muted w-full">No web page in the active tab. Open a site and its note (or its parent domain's) shows up here.</div>
            )}
            {resolution.kind === "inherited" ? (
              <div class="text-xs text-muted w-full">
                {`No note for ${tabHost} itself — showing the ${resolution.matchedHost} note. Edits below change that parent note; create an own note to keep ${tabHost} separate.`}
              </div>
            ) : null}
            <div class="flex flex-row flex-wrap gap-1.5">
              {resolution.kind === "none" && tabHost ? (
                <Btn
                  label={`New note for ${tabHost}`}
                  primary
                  onClick={() => {
                    void engine
                      .createForActiveTab()
                      .then((note) => {
                        refreshList(engine.list());
                        selectNote(engine.get(note.host));
                        say(`Note created for ${note.host}. Add a line below.`);
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              ) : null}
              {resolution.kind === "inherited" && tabHost ? (
                <Btn
                  label={`Create own note for ${tabHost}`}
                  primary
                  onClick={() => {
                    void engine
                      .createForHost(tabHost, tab?.title ?? "")
                      .then((note) => {
                        refreshList(engine.list());
                        selectNote(engine.get(note.host));
                        say(`Own note created for ${note.host}.`);
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              ) : null}
              {resolution.note ? (
                <Btn
                  label="View note"
                  onClick={() => {
                    const note = notes.find((entry) => entry.host === resolution.matchedHost) ?? null;
                    selectNote(note);
                  }}
                />
              ) : null}
            </div>
          </Card>
        </div>

        <div class="flex flex-col gap-2 w-full">
          <SectionTitle title="Note" hint={selected ? selected.host : quickTargetHost ? `quick-add creates ${quickTargetHost}.md` : "select a note below"} />
          <Card>
            {selected ? (
              <div class="flex flex-col gap-2 w-full">
                <div class="flex flex-row items-center gap-2">
                  <Favicon url={`https://${selected.host}`} size={16} />
                  <div class="flex flex-col flex-1 min-w-0">
                    <div class="text-sm font-medium truncate">{selected.title}</div>
                    <div class="text-xs text-muted truncate">
                      {`${selected.host} · updated ${shortDate(selected.updatedAt)} · ${selected.body.length} chars`}
                    </div>
                  </div>
                  {selected.pinned ? <Badge label="Pinned" /> : null}
                  {resolution.kind === "inherited" && selected.host === resolution.matchedHost ? <Badge label={`Inherited by ${tabHost}`} /> : null}
                </div>
                <TextInput
                  key={`${selected.host}-title`}
                  value={titleDraft}
                  placeholder="Note title — Enter to save"
                  onChange={(value: string) => setTitleDraft(value)}
                  onSubmit={(value: string) => {
                    void engine
                      .setTitle(selected.host, value)
                      .then(() => afterChange("Title saved."))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <SwitchRow
                  label="Pinned"
                  hint="Pinned notes sort first and can notify on visit"
                  on={selected.pinned}
                  onClick={() => {
                    void engine
                      .togglePin(selected.host)
                      .then((note) => afterChange(note.pinned ? "Note pinned." : "Note unpinned."))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              </div>
            ) : (
              <div class="text-xs text-muted w-full">
                {quickTargetHost
                  ? `No note selected. Quick-add below creates ${quickTargetHost}.md, or pick a note from All notes.`
                  : "No note selected. Open a website or pick a note from All notes."}
              </div>
            )}

            <Divider />

            <div class="flex flex-col gap-2 w-full">
              <SubHeader title="Quick add" hint="one dated line, Enter to append" />
              <TextInput
                value={quickDraft}
                placeholder={quickTargetHost ? `Add a line to ${quickTargetHost}…` : "Open a website to add a line…"}
                onChange={(value: string) => setQuickDraft(value)}
                onSubmit={(value: string) => void submitQuickAdd(value)}
              />
              <div class="text-xs text-muted w-full">
                Ardia text fields are single-line, so longer writing goes in your editor (Edit file) or via Paste. Quick-add appends “- [date] your line”.
              </div>
            </div>

            {selected ? (
              <div class="flex flex-col gap-2 w-full">
                <Divider />
                <SubHeader title="Preview" hint={`${selected.filename} · rendered markdown`} />
                {selected.body.trim() ? (
                  <div class="rounded-lg border border-border bg-background px-3 py-2">
                    <Markdown source={selected.body.slice(0, LIMITS.MAX_BODY_CHARS)} />
                  </div>
                ) : (
                  <div class="text-xs text-muted w-full">Empty note. Quick-add a line above, paste text, or open the file in your editor.</div>
                )}
                <div class="flex flex-row flex-wrap gap-1.5">
                  <Btn
                    label="Edit file"
                    primary
                    onClick={() => {
                      void realHost.openPath(selected.path).catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn label="Paste append" onClick={() => void pasteInto("append")} />
                  <Btn label="Paste replace" onClick={() => void pasteInto("replace")} />
                  <Btn
                    label="Copy note"
                    onClick={() => {
                      void writeText(serializeNote(selected))
                        .then(() => say("Note markdown copied."))
                        .catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn
                    label="Open site"
                    onClick={() => {
                      void engine.openSite(selected.host).catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn label="Delete" danger onClick={() => setConfirmDelete(true)} />
                </div>
              </div>
            ) : null}
          </Card>
        </div>

        <div class="flex flex-col gap-2 w-full">
          <SectionTitle title="All notes" hint={search.trim() ? `${filtered.length} match${filtered.length === 1 ? "" : "es"}` : "pinned first, then recent"} />
          <div class="flex flex-col gap-1.5">
            {filtered.length === 0 ? (
              <Card>
                <div class="text-xs text-muted w-full">
                  {search.trim() ? "No notes match that search." : "No notes yet. Open a site worth remembering and quick-add a line above."}
                </div>
              </Card>
            ) : null}
            {filtered.map((note) => {
              const isSelected = note.host === selectedHost;
              const preview = previewText(note.body, 90);
              return (
                <div
                  key={note.host}
                  class={`flex flex-row items-center gap-2.5 rounded-xl border px-3 py-2 cursor-pointer ${
                    isSelected ? "bg-surface-hover border-accent" : "bg-surface border-border hover:bg-surface-hover"
                  }`}
                  onClick={() => selectNote(note)}
                >
                  <Favicon url={`https://${note.host}`} size={16} />
                  <div class="flex flex-col flex-1 min-w-0 gap-0.5">
                    <div class="flex flex-row items-center gap-1.5">
                      <div class="text-sm font-medium truncate min-w-0">{note.title}</div>
                      {note.pinned ? <Badge label="Pinned" /> : null}
                    </div>
                    <div class="text-xs text-muted truncate">
                      {note.host} · {shortDate(note.updatedAt)}
                      {preview ? ` · ${preview}` : ""}
                    </div>
                  </div>
                  <Btn
                    label="Open site"
                    quiet
                    onClick={() => {
                      void engine.openSite(note.host).catch((error) => say(errorText(error), "error"));
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>

        <div class="flex flex-col gap-2 w-full">
          <SectionTitle title="Folder & settings" hint="plain markdown, git-friendly" />
          <Card>
            <div class="flex flex-row items-center gap-2">
              <div class="text-xs font-mono text-muted truncate flex-1">{engine.dir()}</div>
              <Badge label={isDefaultDir ? "Default" : "Custom"} />
            </div>
            <div class="text-xs text-muted w-full">
              One file per host (e.g. monarch.com.md) with YAML frontmatter. Edit files directly or keep the folder in git — the panel reloads on change. A note on a parent domain shows on its subdomains as inherited.
            </div>
            <div class="flex flex-row flex-wrap gap-1.5">
              <Btn
                label="Open folder"
                onClick={() => {
                  void realHost.openPath(engine.dir()).catch((error) => say(errorText(error), "error"));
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
                      say("Using the default notes folder.");
                    })
                    .catch((error) => say(errorText(error), "error"));
                }}
              />
            </div>
            <TextInput
              value={dirDraft}
              placeholder="Custom notes folder path (e.g. a git checkout or notes vault)"
              onChange={(value: string) => setDirDraft(value)}
              onSubmit={(value: string) => {
                void engine
                  .setDir(value)
                  .then(() => {
                    refreshList(engine.list(), false);
                    say("Notes folder updated.");
                  })
                  .catch((error) => say(errorText(error), "error"));
              }}
            />
            <SwitchRow
              label="Notify on pinned notes"
              hint="Once per tab when you land on a pinned-note site"
              on={notifyPinned}
              onClick={() => {
                void engine
                  .setNotifyPinned(!notifyPinned)
                  .then(() => {
                    refreshList(engine.list());
                    say(notifyPinned ? "Pinned-note notifications off." : "Pinned-note notifications on.");
                  })
                  .catch((error) => say(errorText(error), "error"));
              }}
            />
            {engine.problems().map((problem) => (
              <div key={problem} class="flex flex-row items-center gap-2">
                <div class="size-2 rounded-full bg-danger shrink-0" />
                <div class="flex-1 min-w-0"><div class="text-xs text-danger">{problem}</div></div>
              </div>
            ))}
            <Divider />
            <div class="text-xs text-muted w-full">
              Close hides the panel (notes keep tracking); ⇧⌘N reopens. Commands: “Site Notes: Quick Add”, “Site Notes: Toggle Pin”, “Site Notes: Toggle Panel”. Plugin Inspector: ⌥⇧⌘P.
            </div>
          </Card>
        </div>
      </div>
      {modal}
    </div>
  );
}
