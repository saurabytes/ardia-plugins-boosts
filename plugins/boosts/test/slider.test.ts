import assert from "node:assert/strict";
import test from "node:test";
import { SLIDER_WIDTH, THUMB_RADIUS, clampStep, createThrottle, sliderCommands, valueFromX, xFromValue } from "../src/slider.ts";

const hue = { min: -180, max: 180, step: 1, fallback: 0 };
const size = { min: 90, max: 150, step: 5, fallback: 100 };

test("clamps and rounds to whole steps", () => {
  assert.equal(clampStep(12.4, hue), 12);
  assert.equal(clampStep(999, hue), 180);
  assert.equal(clampStep(-999, hue), -180);
  assert.equal(clampStep(103, size), 105);
  assert.equal(clampStep(10, size), 90);
  assert.ok(Object.is(clampStep(-0.2, hue), 0));
});

test("maps x to value, including outside the canvas", () => {
  assert.equal(valueFromX(THUMB_RADIUS, SLIDER_WIDTH, hue), -180);
  assert.equal(valueFromX(SLIDER_WIDTH / 2, SLIDER_WIDTH, hue), 0);
  assert.equal(valueFromX(SLIDER_WIDTH - THUMB_RADIUS, SLIDER_WIDTH, hue), 180);
  assert.equal(valueFromX(-50, SLIDER_WIDTH, size), 90);
  assert.equal(valueFromX(5000, SLIDER_WIDTH, size), 150);
  assert.equal(valueFromX(10, 0, size), 100);
  assert.equal(valueFromX(Number.NaN, SLIDER_WIDTH, size), 100);
});

test("value to x round-trips at any width", () => {
  for (const width of [120, SLIDER_WIDTH, 333]) {
    for (let value = size.min; value <= size.max; value += size.step) {
      assert.equal(valueFromX(xFromValue(value, width, size), width, size), value);
    }
  }
  assert.equal(xFromValue(500, SLIDER_WIDTH, size), SLIDER_WIDTH - THUMB_RADIUS);
});

test("hue fills from the middle", () => {
  const [, filled, thumb] = sliderCommands(-90, hue) as { x?: number; w?: number; cx?: number }[];
  assert.equal(filled.x, thumb.cx);
  assert.equal(filled.x! + filled.w!, SLIDER_WIDTH / 2);
});

function harness() {
  let time = 0;
  let pending: { run: () => void; at: number } | null = null;
  const sent: number[] = [];
  const throttle = createThrottle({
    initial: 100,
    interval: 80,
    send: (value) => sent.push(value),
    now: () => time,
    setTimer: (run, ms) => (pending = { run, at: time + ms }),
    clearTimer: () => (pending = null),
  });
  const advance = (ms: number) => {
    time += ms;
    if (pending && pending.at <= time) pending.run();
  };
  return { throttle, sent, advance, idle: () => pending === null };
}

test("sends at most once per interval and ends with the last value", () => {
  const { throttle, sent, advance, idle } = harness();
  throttle.move(101);
  throttle.move(102);
  advance(20);
  throttle.move(103);
  assert.deepEqual(sent, [101]);
  advance(60);
  assert.deepEqual(sent, [101, 103]);
  advance(10);
  throttle.move(104);
  throttle.finish();
  assert.deepEqual(sent, [101, 103, 104]);
  assert.ok(idle());
});

test("a click on the current value sends nothing", () => {
  const { throttle, sent, idle } = harness();
  throttle.move(100);
  throttle.finish();
  assert.deepEqual(sent, []);
  assert.ok(idle());
});
