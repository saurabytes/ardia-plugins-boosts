// Reader overlay view: floats in the content.overlay slot as a centered
// reading card. Polls the engine for session state (loading / ready /
// error) and renders the extracted article with the native Markdown
// widget. Registered at runtime by the engine when a session starts.

import type { ViewContext } from "ardia/ui";
import { Markdown } from "ardia/widgets";
import { writeText } from "ardia/clipboard";
import { articleToMarkdown, blocksToMarkdown, readingTimeMinutes } from "./extract.ts";
import { engine } from "./instance.ts";
import type { FontSize, ReaderState } from "./engine.ts";

function Btn(props: { label: string; onClick: () => void; primary?: boolean; active?: boolean; quiet?: boolean }) {
  const base = "px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap";
  const tone = props.primary || props.active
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

function SizePicker(props: { value: FontSize; onPick: (size: FontSize) => void }) {
  const options: { value: FontSize; label: string }[] = [
    { value: "S", label: "S" },
    { value: "M", label: "M" },
    { value: "L", label: "L" },
  ];
  return (
    <div class="flex flex-row rounded-lg border border-border bg-background p-0.5 gap-0.5">
      {options.map((option) => (
        <div
          key={option.value}
          class={`px-2.5 py-1 rounded-md text-xs cursor-pointer ${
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

const SIZE_CLASSES: Record<FontSize, string> = {
  S: "text-sm",
  M: "text-base",
  L: "text-lg",
};

export default function ReaderPanel(_props: {}, cx: ViewContext<{}>) {
  const [state, setState] = cx.useState<ReaderState>(() => engine.getState());
  const [notice, setNotice] = cx.useState<string>("");
  const wired = cx.useRef<boolean>(false);
  const wiringGen = cx.useRef<number>(0);
  const lastTick = cx.useRef<number>(0);
  const intervalId = cx.useRef<ReturnType<typeof setInterval> | null>(null);
  const stateJson = cx.useRef<string>("");

  const refresh = () => {
    const next = engine.getState();
    const json = JSON.stringify(next);
    if (json !== stateJson.current) {
      stateJson.current = json;
      setState(next);
    }
  };

  // Poll the engine while mounted; re-wire if the tick goes stale (a
  // slot unregister/register cycle can leave a previous wiring dead).
  const ensureWired = () => {
    if (wired.current && Date.now() - lastTick.current < 2500) return;
    wired.current = true;
    lastTick.current = Date.now();
    wiringGen.current += 1;
    const gen = wiringGen.current;
    if (intervalId.current) clearInterval(intervalId.current);
    refresh();
    intervalId.current = setInterval(() => {
      if (gen !== wiringGen.current) return;
      lastTick.current = Date.now();
      refresh();
    }, 600);
  };
  ensureWired();

  const article = state.article;
  const minutes = article ? readingTimeMinutes(article.blocks) : 0;
  const meta = [state.host, article?.byline, minutes > 0 ? `${minutes} min read` : ""].filter(Boolean).join(" · ");

  return (
    <div class="absolute inset-0 flex flex-row justify-center px-4">
      <div class="w-[720px] max-w-full mt-6 mb-6 flex flex-col rounded-2xl border border-border bg-surface shadow-lg overflow-hidden text-foreground">
        <div class="flex flex-col gap-2 px-5 py-4 border-b border-border shrink-0">
          <div class="flex flex-row items-start gap-2">
            <div class="flex flex-col flex-1 min-w-0 gap-0.5">
              <div class="text-lg font-semibold w-full">{article?.title || "Reader"}</div>
              <div class="text-xs text-muted w-full truncate">{meta || "Reading view"}</div>
            </div>
            <SizePicker
              value={state.fontSize}
              onPick={(size) => {
                engine.setFontSize(size);
                refresh();
              }}
            />
            {article ? (
              <Btn
                label="Copy markdown"
                onClick={() => {
                  void writeText(articleToMarkdown(article))
                    .then(() => setNotice("Markdown copied."))
                    .catch(() => setNotice("Copy failed."));
                }}
              />
            ) : null}
            <Btn label="Close" quiet onClick={() => void engine.close()} />
          </div>
          {notice ? <div class="text-xs text-muted w-full">{notice}</div> : null}
        </div>

        <div class="flex-1 min-h-0 overflow-y-scroll px-5 py-4">
          {state.status === "loading" ? (
            <div class="flex flex-col items-center gap-2 py-10">
              <div class="text-sm font-medium">Extracting article…</div>
              <div class="text-xs text-muted">{`Reading ${state.host || "this page"} and stripping the clutter.`}</div>
            </div>
          ) : state.status === "error" ? (
            <div class="flex flex-col items-center gap-2 py-10">
              <div class="text-sm font-medium">Couldn't find an article on this page</div>
              <div class="text-xs text-muted">Reader works best on article and blog pages. Try opening the full story first.</div>
              <Btn label="Close" primary onClick={() => void engine.close()} />
            </div>
          ) : article ? (
            <div class={SIZE_CLASSES[state.fontSize]}>
              <Markdown source={blocksToMarkdown(article.blocks)} />
            </div>
          ) : (
            <div class="flex flex-col items-center gap-2 py-10">
              <div class="text-sm font-medium">Nothing to read yet</div>
              <div class="text-xs text-muted">Toggle Reader on an article page with ⇧⌘R.</div>
            </div>
          )}
        </div>

        <div class="flex flex-row items-center gap-2 px-5 py-2 border-t border-border shrink-0">
          <div class="flex-1 min-w-0"><div class="text-xs text-muted">⇧⌘R toggles Reader · navigating away closes it</div></div>
          {article ? <div class="text-xs text-muted">{`${article.blocks.length} blocks`}</div> : null}
        </div>
      </div>
    </div>
  );
}
