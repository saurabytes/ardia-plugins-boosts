// Video Controls pure logic: speed steps, time formatting, bridge-payload
// sanitizing, host keys, and the remembered-speed map. No host imports —
// fully unit-testable (same pattern as the Boosts/Clipper pure modules).

export const SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export const LIMITS = {
  MIN_SPEED: 0.25,
  MAX_SPEED: 4,
  SEEK_SECONDS: 10,
  VOLUME_STEP: 0.1,
  MAX_TITLE: 300,
  MAX_HOST: 253,
  MAX_REMEMBERED_HOSTS: 100,
  MAX_VIDEOS: 64,
} as const;

export interface VideoState {
  frameId: string;
  hasVideo: boolean;
  playing: boolean;
  currentTime: number;
  duration: number; // 0 when unknown/live
  live: boolean;
  playbackRate: number;
  volume: number; // 0..1
  muted: boolean;
  loop: boolean;
  pip: boolean;
  title: string;
  host: string;
  url: string;
  videoCount: number;
  area: number; // rendered area of the primary video, for frame ranking
  at: number; // report timestamp (ms)
}

export const EMPTY_STATE: VideoState = {
  frameId: "",
  hasVideo: false,
  playing: false,
  currentTime: 0,
  duration: 0,
  live: false,
  playbackRate: 1,
  volume: 1,
  muted: false,
  loop: false,
  pip: false,
  title: "",
  host: "",
  url: "",
  videoCount: 0,
  area: 0,
  at: 0,
};

// ---------- numbers ----------

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampSpeed(rate: number): number {
  const clean = finiteNumber(rate, 1);
  return Math.round(clamp(clean, LIMITS.MIN_SPEED, LIMITS.MAX_SPEED) * 100) / 100;
}

// Snap an arbitrary rate to the nearest step (ties go to the higher step,
// so 1.125 becomes 1.25 — "faster" wins ties, matching speed-up feel).
export function nearestStep(rate: number): number {
  const clean = clampSpeed(rate);
  let best: number = SPEED_STEPS[0];
  for (const step of SPEED_STEPS) {
    if (Math.abs(step - clean) <= Math.abs(best - clean)) best = step;
  }
  return best;
}

export function nextSpeed(rate: number): number {
  const clean = clampSpeed(rate);
  for (const step of SPEED_STEPS) {
    if (step > clean + 0.001) return step;
  }
  return SPEED_STEPS[SPEED_STEPS.length - 1];
}

export function prevSpeed(rate: number): number {
  const clean = clampSpeed(rate);
  for (let i = SPEED_STEPS.length - 1; i >= 0; i--) {
    if (SPEED_STEPS[i] < clean - 0.001) return SPEED_STEPS[i];
  }
  return SPEED_STEPS[0];
}

export function speedLabel(rate: number): string {
  const clean = clampSpeed(rate);
  return `${Number.isInteger(clean) ? clean.toFixed(0) : String(clean)}×`;
}

export function clampVolume(volume: number): number {
  return Math.round(clamp(finiteNumber(volume, 1), 0, 1) * 100) / 100;
}

export function volumePercent(volume: number): number {
  return Math.round(clampVolume(volume) * 100);
}

// ---------- time ----------

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function progressPercent(currentTime: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.round(clamp((finiteNumber(currentTime, 0) / duration) * 100, 0, 100) * 10) / 10;
}

export function seekTarget(currentTime: number, deltaSeconds: number, duration: number): number {
  const target = finiteNumber(currentTime, 0) + finiteNumber(deltaSeconds, 0);
  const max = Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;
  return Math.round(clamp(target, 0, max) * 100) / 100;
}

// ---------- hosts & urls ----------

// Ardia plugins run in a QuickJS VM with no URL global: parse by hand.
export function hostOf(url: string): string {
  const match = /^(?:https?:\/\/)?(?:[^@/]+@)?([a-z0-9.-]+)/i.exec(url.trim());
  if (!match) return "";
  const host = match[1].toLowerCase();
  return host === "localhost" || host.includes(".") ? host : "";
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

// Remembered-speed key: lowercase hostname without a leading "www.".
export function hostKey(urlOrHost: string): string {
  const host = urlOrHost.includes("://") ? hostOf(urlOrHost) : urlOrHost.toLowerCase().trim();
  const clean = host.startsWith("www.") ? host.slice(4) : host;
  return clean.slice(0, LIMITS.MAX_HOST);
}

// Per-site match pattern for the controller scripts (subdomains included).
export function patternForHost(host: string): string {
  const base = hostKey(host);
  return base ? `*://*.${base}/*` : "";
}

// ---------- bridge payload sanitizing ----------

function asBool(value: unknown): boolean {
  return value === true;
}

function asText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function sanitizeState(raw: unknown, now: number = Date.now()): VideoState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_STATE, at: now };
  const data = raw as Record<string, unknown>;
  const live = data.live === true || data.duration === Number.POSITIVE_INFINITY;
  const durationRaw = finiteNumber(data.duration, 0);
  const duration = live || durationRaw < 0 ? 0 : Math.min(durationRaw, 86400 * 7);
  return {
    frameId: asText(data.frameId, 64),
    hasVideo: asBool(data.hasVideo),
    playing: asBool(data.playing),
    currentTime: Math.max(0, Math.min(finiteNumber(data.currentTime, 0), duration > 0 ? duration : 86400 * 7)),
    duration,
    live,
    playbackRate: clampSpeed(finiteNumber(data.playbackRate, 1)),
    volume: clampVolume(finiteNumber(data.volume, 1)),
    muted: asBool(data.muted),
    loop: asBool(data.loop),
    pip: asBool(data.pip),
    title: asText(data.title, LIMITS.MAX_TITLE),
    host: hostKey(asText(data.host, LIMITS.MAX_HOST)),
    url: typeof data.url === "string" && isWebUrl(data.url) ? data.url.slice(0, 2048) : "",
    videoCount: Math.round(clamp(finiteNumber(data.videoCount, 0), 0, LIMITS.MAX_VIDEOS)),
    area: Math.max(0, Math.min(finiteNumber(data.area, 0), 1e9)),
    at: now,
  };
}

// Rank frame reports: a playing video beats a paused one, then larger
// rendered area wins. Reports without a video rank last.
export function rankState(state: VideoState): number {
  if (!state.hasVideo) return -1;
  return (state.playing ? 1e12 : 0) + state.area;
}

export function pickBestState(reports: VideoState[]): VideoState | null {
  let best: VideoState | null = null;
  for (const report of reports) {
    if (!best || rankState(report) > rankState(best)) best = report;
  }
  return best;
}

// ---------- remembered speeds ----------

export type RememberedSpeeds = Record<string, number>;

export function sanitizeRemembered(raw: unknown): RememberedSpeeds {
  const out: RememberedSpeeds = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const host = hostKey(key);
    if (!host) continue;
    const rate = clampSpeed(finiteNumber(value, 1));
    if (rate === 1) continue; // 1× is the default; don't store noise
    out[host] = rate;
    if (Object.keys(out).length >= LIMITS.MAX_REMEMBERED_HOSTS) break;
  }
  return out;
}

export function rememberSpeed(map: RememberedSpeeds, host: string, rate: number): RememberedSpeeds {
  const key = hostKey(host);
  const next = { ...map };
  if (!key) return next;
  const clean = clampSpeed(rate);
  if (clean === 1) {
    delete next[key];
    return next;
  }
  if (!(key in next) && Object.keys(next).length >= LIMITS.MAX_REMEMBERED_HOSTS) {
    // At cap: evict the first (oldest-inserted) entry.
    const oldest = Object.keys(next)[0];
    if (oldest) delete next[oldest];
  }
  next[key] = clean;
  return next;
}

export function rememberedFor(map: RememberedSpeeds, host: string): number | null {
  const key = hostKey(host);
  if (!key) return null;
  const rate = map[key];
  return typeof rate === "number" ? clampSpeed(rate) : null;
}

// ---------- commands ----------

export type VideoCommand =
  | { type: "toggle-play" }
  | { type: "set-speed"; rate: number }
  | { type: "speed-up" }
  | { type: "speed-down" }
  | { type: "seek"; delta: number }
  | { type: "seek-to"; time: number }
  | { type: "toggle-mute" }
  | { type: "set-volume"; volume: number }
  | { type: "toggle-loop" }
  | { type: "request-pip" }
  | { type: "request-state" };

// Validate/normalize a command before it goes over the bridge.
export function sanitizeCommand(command: VideoCommand): VideoCommand {
  switch (command.type) {
    case "set-speed":
      return { type: "set-speed", rate: clampSpeed(command.rate) };
    case "seek":
      return { type: "seek", delta: clamp(finiteNumber(command.delta, 0), -3600, 3600) };
    case "seek-to":
      return { type: "seek-to", time: Math.max(0, finiteNumber(command.time, 0)) };
    case "set-volume":
      return { type: "set-volume", volume: clampVolume(command.volume) };
    default:
      return command;
  }
}
