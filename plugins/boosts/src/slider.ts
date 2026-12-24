// Maths and drag throttling for the panel's Canvas sliders. No UI imports, so
// it can be tested on its own.

export type SliderSpec = { min: number; max: number; step: number; fallback: number };

export const SLIDER_WIDTH = 180;
export const SLIDER_HEIGHT = 20;
export const THUMB_RADIUS = 7;

export function clampStep(value: number, spec: SliderSpec): number {
  const stepped = Math.round(value / spec.step) * spec.step;
  return Math.min(spec.max, Math.max(spec.min, stepped)) + 0; // no -0
}

// The thumb's centre travels from THUMB_RADIUS to width - THUMB_RADIUS.
export function valueFromX(x: number, width: number, spec: SliderSpec): number {
  const track = width - THUMB_RADIUS * 2;
  if (!(track > 0) || !Number.isFinite(x)) return clampStep(spec.fallback, spec);
  const ratio = Math.min(1, Math.max(0, (x - THUMB_RADIUS) / track));
  return clampStep(spec.min + ratio * (spec.max - spec.min), spec);
}

export function xFromValue(value: number, width: number, spec: SliderSpec): number {
  const ratio = Math.min(1, Math.max(0, (value - spec.min) / (spec.max - spec.min)));
  return THUMB_RADIUS + ratio * Math.max(0, width - THUMB_RADIUS * 2);
}

// Track, filled part and thumb. A range that crosses zero fills from zero.
export function sliderCommands(value: number, spec: SliderSpec) {
  const middle = SLIDER_HEIGHT / 2;
  const start = xFromValue(spec.min < 0 ? 0 : spec.min, SLIDER_WIDTH, spec);
  const end = xFromValue(value, SLIDER_WIDTH, spec);
  const bar = (x: number, w: number, fill: string) => ({ type: "roundedRect" as const, x, y: middle - 2, w, h: 4, radius: 2, fill });
  return [
    bar(THUMB_RADIUS, SLIDER_WIDTH - THUMB_RADIUS * 2, "border"),
    bar(Math.min(start, end), Math.abs(end - start), "accent"),
    { type: "circle" as const, cx: end, cy: middle, r: THUMB_RADIUS, fill: "foreground", stroke: "background", width: 2 },
  ];
}

// Sends the dragged value at most once per interval. finish() sends whatever
// is still waiting, so the last value is never lost.
export function createThrottle(options: {
  initial: number;
  interval: number;
  send: (value: number) => void;
  now: () => number;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
}): { move: (value: number) => void; finish: () => void } {
  let latest = options.initial;
  let sent = options.initial;
  let sentAt = -Infinity;
  let timer: unknown = null;
  const flush = () => {
    if (timer !== null) {
      options.clearTimer(timer);
      timer = null;
    }
    if (latest === sent) return;
    sent = latest;
    sentAt = options.now();
    options.send(sent);
  };
  return {
    move(value) {
      latest = value;
      const wait = sentAt + options.interval - options.now();
      if (wait <= 0) flush();
      else if (timer === null) timer = options.setTimer(flush, wait);
    },
    finish: flush,
  };
}
