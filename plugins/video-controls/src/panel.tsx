// Video Controls dock panel: now-playing card with progress, transport
// controls, speed segmented control, volume/loop/PiP, and per-host speed
// memory. Visual language follows Boosts v0.1.2 (LiquidGlass header,
// cards, badges, settings rows, segmented controls); wiring follows
// Clipper's generation-guarded re-wiring fix.

import type { ViewContext } from "ardia/ui";
import { Favicon, LiquidGlass } from "ardia/widgets";
import { active, activeChanged, updated } from "ardia/tabs";
import { message } from "ardia/extensions";
import {
  LIMITS,
  SPEED_STEPS,
  clampVolume,
  formatTime,
  hostKey,
  nearestStep,
  progressPercent,
  speedLabel,
  volumePercent,
  type VideoCommand,
} from "./video.ts";
import { engine } from "./instance.ts";
import { TOPIC_READY, TOPIC_STATE } from "./controller.ts";
import type { EngineState } from "./engine.ts";

type TabLike = { id: string; url: string; title: string; favicon?: string | null; loading?: boolean };
type Status = { text: string; kind: "ok" | "error" | "info" };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------- primitives (Boosts v0.1.2 language) ----------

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

function Segmented(props: { options: { value: string; label: string }[]; value: string; onPick: (value: string) => void }) {
  return (
    <div class="flex flex-row rounded-lg border border-border bg-background p-0.5 gap-0.5">
      {props.options.map((option) => (
        <div
          key={option.value}
          class={`flex-1 text-center px-1 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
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

// ---------- panel ----------

export default function VideoControlsPanel(_props: {}, cx: ViewContext<{}>) {
  const [state, setState] = cx.useState<EngineState>(() => engine.getState());
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const wired = cx.useRef<boolean>(false);
  const wiringGen = cx.useRef<number>(0);
  const lastTick = cx.useRef<number>(0);
  const intervalId = cx.useRef<ReturnType<typeof setInterval> | null>(null);
  const statusTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateJson = cx.useRef<string>("");

  const say = (text: string, kind: Status["kind"] = "ok") => {
    setStatus({ text, kind });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus({ text: "", kind: "info" }), kind === "error" ? 9000 : 5000);
  };

  const refresh = () => {
    const next = engine.getState();
    const json = JSON.stringify(next);
    if (json !== stateJson.current) {
      stateJson.current = json;
      setState(next);
    }
  };

  const send = (command: VideoCommand) => {
    try {
      engine.sendCommand(command);
      setTimeout(refresh, 120);
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  // Wiring: subscriptions + 2s poll. A dock close/reopen cycle can leave a
  // previous wiring dead while the view instance survives, so wiring is
  // re-established whenever the poll tick goes stale. Handlers from older
  // generations no-op via the generation guard (Clipper's fix).
  const ensureWired = () => {
    if (wired.current && Date.now() - lastTick.current < 4500) return;
    wired.current = true;
    lastTick.current = Date.now();
    wiringGen.current += 1;
    const gen = wiringGen.current;
    if (intervalId.current) clearInterval(intervalId.current);
    engine.onTabChanged();
    refresh();
    activeChanged.on((_next: TabLike | null) => {
      if (gen !== wiringGen.current) return;
      engine.onTabChanged();
      refresh();
    });
    updated.on(() => {
      if (gen !== wiringGen.current) return;
      engine.onTabChanged();
      refresh();
    });
    message.on((event: { topic: string; payload: unknown }) => {
      if (gen !== wiringGen.current) return;
      if (event.topic === TOPIC_STATE) {
        engine.handleState(event.payload ?? {});
        refresh();
      } else if (event.topic === TOPIC_READY) {
        engine.handleReady();
        refresh();
      }
    });
    intervalId.current = setInterval(() => {
      if (gen !== wiringGen.current) return;
      lastTick.current = Date.now();
      engine.poll();
      refresh();
    }, 2000);
  };
  ensureWired();

  const video = state.video;
  const tab = state.tab;
  const rememberedHere = state.host ? state.remembered[hostKey(state.host)] : undefined;
  const speedValue = video ? String(nearestStep(video.playbackRate)) : "1";

  return (
    <div class="flex flex-col h-full bg-background text-foreground">
      <div class="relative shrink-0">
        <LiquidGlass radius={0} />
        <div class="relative flex flex-col gap-2 px-3 py-3 border-b border-border">
          <div class="flex flex-row items-center gap-2">
            <div class="flex flex-col flex-1 min-w-0">
              <div class="text-base font-semibold w-full">Video Controls</div>
              <div class="text-xs text-muted w-full truncate">
                {video ? `${video.playing ? "Playing" : "Paused"} · ${speedLabel(video.playbackRate)}` : state.host || "no video yet"}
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
          <div class="text-xs text-muted w-full">Close hides this panel; reopen with ⌘⇧V or “Video Controls: Toggle Panel”.</div>
        </div>
      </div>

      <div class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <SectionTitle title="Now playing" hint={state.host || undefined} />
          <Card>
            {state.status === "no-tab" ? (
              <div class="text-xs text-muted w-full">No web page in the active tab. Open a video — YouTube works well — then come back here.</div>
            ) : state.status === "waiting" ? (
              <div class="flex flex-col gap-2">
                <div class="text-xs text-muted w-full">
                  {`The video controller is registered for ${state.host}, but page scripts only start on navigation — this already-open tab needs one reload before controls connect.`}
                </div>
                <div class="flex flex-row flex-wrap gap-1.5">
                  <Btn
                    label="Reload tab once"
                    primary
                    onClick={() => {
                      void engine
                        .reloadActiveTab()
                        .then(() => say("Reloading — controls connect in a moment.", "info"))
                        .catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn label="Check again" onClick={() => { engine.requestState(); setTimeout(refresh, 150); }} />
                </div>
              </div>
            ) : state.status === "no-video" || !video ? (
              <div class="flex flex-col gap-2">
                <div class="text-xs text-muted w-full">{`Connected to ${state.host}, but no video found on this page yet. Start a video, then check again.`}</div>
                <div class="flex flex-row flex-wrap gap-1.5">
                  <Btn label="Check again" onClick={() => { engine.requestState(); setTimeout(refresh, 150); }} />
                </div>
              </div>
            ) : (
              <div class="flex flex-col gap-3">
                <div class="flex flex-row items-center gap-2">
                  {tab ? <Favicon url={tab.url} favicon={tab.favicon ?? undefined} size={18} /> : null}
                  <div class="flex flex-col flex-1 min-w-0">
                    <div class="text-sm font-medium truncate">{video.title || tab?.title || state.host}</div>
                    <div class="flex flex-row flex-wrap gap-1 items-center">
                      <Badge label={video.host || state.host} />
                      {video.live ? <Badge label="LIVE" /> : null}
                      {video.videoCount > 1 ? <Badge label={`${video.videoCount} videos`} /> : null}
                      {video.pip ? <Badge label="PiP" /> : null}
                    </div>
                  </div>
                </div>

                <div class="flex flex-col gap-1">
                  <div class="h-1.5 rounded-full bg-background border border-border overflow-hidden">
                    <div class="h-full bg-accent" style={{ width: `${progressPercent(video.currentTime, video.duration)}%` }} />
                  </div>
                  <div class="flex flex-row items-center">
                    <div class="flex-1 min-w-0"><div class="text-xs text-muted">{formatTime(video.currentTime)}</div></div>
                    <div class="text-xs text-muted">{video.live ? "live" : formatTime(video.duration)}</div>
                  </div>
                </div>

                <div class="flex flex-row flex-wrap gap-1.5 items-center">
                  <Btn label={`−${LIMITS.SEEK_SECONDS}s`} onClick={() => send({ type: "seek", delta: -LIMITS.SEEK_SECONDS })} />
                  <Btn label={video.playing ? "Pause" : "Play"} primary onClick={() => send({ type: "toggle-play" })} />
                  <Btn label={`+${LIMITS.SEEK_SECONDS}s`} onClick={() => send({ type: "seek", delta: LIMITS.SEEK_SECONDS })} />
                  <Btn label={video.muted ? "Unmute" : "Mute"} onClick={() => send({ type: "toggle-mute" })} />
                </div>

                <div class="flex flex-col gap-1">
                  <div class="text-xs text-muted w-full">{`Speed${rememberedHere ? ` · remembered for this site: ${speedLabel(rememberedHere)}` : ""}`}</div>
                  <Segmented
                    options={SPEED_STEPS.map((step) => ({ value: String(step), label: speedLabel(step) }))}
                    value={speedValue}
                    onPick={(value) => send({ type: "set-speed", rate: Number(value) })}
                  />
                </div>

                <div class="flex flex-row items-center gap-2">
                  <div class="flex-1 min-w-0"><div class="text-xs text-muted">{`Volume ${video.muted ? "muted" : `${volumePercent(video.volume)}%`}`}</div></div>
                  <Btn label="−" onClick={() => send({ type: "set-volume", volume: clampVolume(video.volume - LIMITS.VOLUME_STEP) })} />
                  <Btn label="+" onClick={() => send({ type: "set-volume", volume: clampVolume(video.volume + LIMITS.VOLUME_STEP) })} />
                </div>

                <Divider />
                <SwitchRow label="Loop" hint="Replay when the video ends" on={video.loop} onClick={() => send({ type: "toggle-loop" })} />
                <div class="flex flex-row flex-wrap gap-1.5">
                  <Btn
                    label={video.pip ? "Exit picture-in-picture" : "Picture-in-picture"}
                    onClick={() => {
                      send({ type: "request-pip" });
                      say("PiP requested — some players refuse it; the video badge shows when it's active.", "info");
                    }}
                  />
                </div>
              </div>
            )}
          </Card>
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Speed memory" hint="per site" />
          <Card>
            <SwitchRow
              label="Remember speed per site"
              hint="Auto-apply your last speed on each site"
              on={state.rememberSpeed}
              onClick={() => {
                void engine.setRememberSpeed(!state.rememberSpeed).then(refresh);
              }}
            />
            {Object.keys(state.remembered).length === 0 ? (
              <div class="text-xs text-muted w-full">Nothing remembered yet. Pick a speed above and it sticks for that site (1× clears it).</div>
            ) : (
              (Object.entries(state.remembered) as [string, number][]).map(([hostName, rate]) => (
                <div key={hostName} class="flex flex-row items-center gap-2">
                  <div class="text-xs flex-1 truncate">{hostName}</div>
                  <Badge label={speedLabel(rate)} />
                  <Btn
                    label="Forget"
                    quiet
                    onClick={() => {
                      void engine.forgetHost(hostName).then(refresh);
                    }}
                  />
                </div>
              ))
            )}
          </Card>
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Shortcuts" hint="command bar for the rest" />
          <Card>
            <div class="text-xs text-muted w-full">
              ⌘⇧V toggles this panel. Play/pause, speed, seek, and mute are command-bar commands (“Video Controls: …”) on purpose — binding them to keys would hijack shortcuts the page itself uses (YouTube's space, arrows, and number keys).
            </div>
            <div class="text-xs text-muted w-full">Commands: Toggle Panel, Toggle Play/Pause, Speed Up, Speed Down, Seek Back 10s, Seek Forward 10s, Toggle Mute. Plugin Inspector: ⌥⇧⌘P.</div>
          </Card>
        </div>
      </div>
    </div>
  );
}
