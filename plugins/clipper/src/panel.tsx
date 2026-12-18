// Clipper dock panel: clip the current page or selection, browse recent
// clips, and manage the clips folder. Clips are plain markdown files on
// disk; the panel reads them through the engine and refreshes on a poll.

import type { ViewContext } from "ardia/ui";
import { Favicon, LiquidGlass, TextInput } from "ardia/widgets";
import { active, activeChanged, updated } from "ardia/tabs";
import { message } from "ardia/extensions";
import { writeText } from "ardia/clipboard";
import { hostOf, isWebUrl, type CaptureMode } from "./clip.ts";
import { engine, realHost } from "./instance.ts";
import { TOPIC_CAPTURED } from "./capture.ts";
import type { ClipInfo } from "./engine.ts";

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

// ---------- primitives ----------

function Btn(props: { label: string; onClick: () => void; primary?: boolean; quiet?: boolean }) {
  const base = "px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap";
  const tone = props.primary
    ? "bg-accent text-accent-foreground border-accent"
    : props.quiet
      ? "bg-transparent text-muted border-transparent hover:bg-surface-hover hover:text-foreground"
      : "bg-surface text-foreground border-border hover:bg-surface-hover";
  return (
    <div class={`${base} ${tone}`} onClick={props.onClick}>
      {props.label}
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

function Divider() {
  return <div class="border-t border-border" />;
}

function Card(props: { children?: unknown }) {
  return <div class="flex flex-col gap-3 rounded-xl border border-border bg-surface px-3 py-3">{props.children as never}</div>;
}

// ---------- panel ----------

export default function ClipperPanel(_props: {}, cx: ViewContext<{}>) {
  const [clips, setClips] = cx.useState<ClipInfo[]>([]);
  const [tab, setTab] = cx.useState<TabLike | null>(() => active());
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const [capturing, setCapturing] = cx.useState<CaptureMode | null>(null);
  const [dirDraft, setDirDraft] = cx.useState<string>("");
  const wired = cx.useRef<boolean>(false);
  const wiringGen = cx.useRef<number>(0);
  const lastTick = cx.useRef<number>(0);
  const intervalId = cx.useRef<ReturnType<typeof setInterval> | null>(null);
  const statusTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const clipsJson = cx.useRef<string>("");

  const tabHost = tab && isWebUrl(tab.url) ? hostOf(tab.url) : "";

  const say = (text: string, kind: Status["kind"] = "ok") => {
    setStatus({ text, kind });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus({ text: "", kind: "info" }), kind === "error" ? 9000 : 5000);
  };

  const refreshClips = (list: ClipInfo[]) => {
    clipsJson.current = JSON.stringify(list);
    setClips(list);
  };

  // Wiring: subscriptions + poll. A dock close/reopen cycle can leave a
  // previous wiring dead while the view instance survives, so wiring is
  // re-established whenever the poll tick goes stale. Handlers from older
  // generations no-op via the generation guard.
  const ensureWired = () => {
    if (wired.current && Date.now() - lastTick.current < 4500) return;
    wired.current = true;
    lastTick.current = Date.now();
    wiringGen.current += 1;
    const gen = wiringGen.current;
    if (intervalId.current) clearInterval(intervalId.current);
    void engine
      .refresh()
      .then((list) => refreshClips(list))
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
    message.on((event: { topic: string; payload: unknown }) => {
      if (gen !== wiringGen.current) return;
      if (event.topic === TOPIC_CAPTURED) {
        setCapturing(null);
        void engine.refresh().then((list) => {
          refreshClips(list);
          say("Clip saved.");
        });
      }
    });
    intervalId.current = setInterval(() => {
      if (gen !== wiringGen.current) return;
      lastTick.current = Date.now();
      void engine.refresh().then((list) => {
        if (JSON.stringify(list) !== clipsJson.current) refreshClips(list);
        const currentTab = active();
        setTab((previous) => (previous?.url === currentTab?.url && previous?.id === currentTab?.id ? previous : currentTab));
        if (!engine.pendingCapture()) setCapturing(null);
      });
    }, 2000);
  };
  ensureWired();

  const beginCapture = async (mode: CaptureMode) => {
    try {
      setCapturing(mode);
      await engine.startCapture(mode);
      say(mode === "selection" ? "Reloading the tab to capture your selection…" : "Reloading the tab to capture the page text…", "info");
    } catch (error) {
      setCapturing(null);
      say(errorText(error), "error");
    }
  };

  return (
    <div class="flex flex-col h-full bg-background text-foreground">
      <div class="relative shrink-0">
        <LiquidGlass radius={0} />
        <div class="relative flex flex-col gap-2 px-3 py-3 border-b border-border">
          <div class="flex flex-row items-center gap-2">
            <div class="flex flex-col flex-1 min-w-0">
              <div class="text-base font-semibold w-full">Clipper</div>
              <div class="text-xs text-muted w-full truncate">
                {`${clips.length} clip${clips.length === 1 ? "" : "s"} · markdown files`}
              </div>
            </div>
            <Btn label="Close" onClick={() => void engine.closePanel()} />
          </div>
          {status.text ? (
            <div class="flex flex-row items-center gap-2">
              <div class={`size-2 rounded-full shrink-0 ${status.kind === "error" ? "bg-danger" : status.kind === "info" ? "bg-accent" : "bg-success"}`} />
              <div class="flex-1 min-w-0"><div class={`text-xs ${status.kind === "error" ? "text-danger" : "text-muted"}`}>{status.text}</div></div>
            </div>
          ) : null}
          <div class="text-xs text-muted w-full">Close hides this panel; reopen with “Clipper: Toggle Panel”. ⌘⇧C clips the selection.</div>
        </div>
      </div>

      <div class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <SectionTitle title="This page" hint={tabHost || "open a website to clip it"} />
          <Card>
            {tab && isWebUrl(tab.url) ? (
              <div class="flex flex-row items-center gap-2">
                <Favicon url={tab.url} favicon={tab.favicon ?? undefined} size={18} />
                <div class="flex flex-col flex-1 min-w-0">
                  <div class="text-sm font-medium truncate">{tab.title || tabHost}</div>
                  <div class="text-xs text-muted truncate">{tab.url}</div>
                </div>
              </div>
            ) : (
              <div class="text-xs text-muted w-full">No web page in the active tab. Open an article, select text if you like, then clip it.</div>
            )}
            <div class="flex flex-row flex-wrap gap-1.5">
              <Btn label={capturing === "selection" ? "Clipping…" : "Clip selection"} primary onClick={() => void beginCapture("selection")} />
              <Btn label={capturing === "page" ? "Clipping…" : "Clip page"} onClick={() => void beginCapture("page")} />
            </div>
            <div class="text-xs text-muted w-full">
              Clipping reloads the tab once so the capture script can read the page. Selection clips fall back to the page text when nothing is selected.
            </div>
          </Card>
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Recent clips" hint="newest first" />
          <div class="flex flex-col gap-1.5">
            {clips.length === 0 ? (
              <Card>
                <div class="text-xs text-muted w-full">No clips yet. Clip this page above — it lands here as a markdown file.</div>
              </Card>
            ) : null}
            {clips.map((clip) => (
              <div key={clip.filename} class="flex flex-row items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2">
                <div class="flex flex-col flex-1 min-w-0 gap-0.5">
                  <div class="text-sm font-medium truncate">{clip.title}</div>
                  <div class="flex flex-row flex-wrap gap-1 items-center">
                    {clip.source ? <Badge label={clip.source} /> : null}
                    {clip.clipped ? <div class="text-xs text-muted">{shortDate(clip.clipped)}</div> : null}
                  </div>
                  <div class="text-xs text-muted font-mono truncate">{clip.filename}</div>
                </div>
                <Btn
                  label="Copy"
                  quiet
                  onClick={() => {
                    void engine
                      .readClip(clip.filename)
                      .then((text) => writeText(text))
                      .then(() => say("Markdown copied."))
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
                <Btn
                  label="Open"
                  onClick={() => {
                    void realHost.openPath(clip.path).catch((error) => say(errorText(error), "error"));
                  }}
                />
              </div>
            ))}
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Folder" hint="plain markdown, git-friendly" />
          <Card>
            <div class="text-xs font-mono text-muted w-full truncate">{engine.dir()}</div>
            <div class="text-xs text-muted w-full">
              Each clip is one .md file: YAML frontmatter (title, url, clipped, source), then your selection or the page text. Point this at a notes vault or a git checkout if you like.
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
                      void engine.refresh().then((list) => refreshClips(list));
                      say("Using the default clips folder.");
                    })
                    .catch((error) => say(errorText(error), "error"));
                }}
              />
            </div>
            <TextInput
              value={dirDraft}
              placeholder="Custom clips folder path (e.g. a notes vault)"
              onChange={(value: string) => setDirDraft(value)}
              onSubmit={(value: string) => {
                void engine
                  .setDir(value)
                  .then(() => {
                    void engine.refresh().then((list) => refreshClips(list));
                    say("Clips folder updated.");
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
            <div class="text-xs text-muted w-full">Commands: “Clipper: Clip Page”, “Clipper: Clip Selection” (⌘⇧C), “Clipper: Toggle Panel”. Plugin Inspector: ⌥⇧⌘P.</div>
          </Card>
        </div>
      </div>
    </div>
  );
}
