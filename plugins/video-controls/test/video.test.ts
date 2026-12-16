import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_STATE,
  clampSpeed,
  clampVolume,
  formatTime,
  hostKey,
  hostOf,
  isWebUrl,
  nearestStep,
  nextSpeed,
  patternForHost,
  pickBestState,
  prevSpeed,
  progressPercent,
  rankState,
  rememberSpeed,
  rememberedFor,
  sanitizeCommand,
  sanitizeRemembered,
  sanitizeState,
  seekTarget,
  speedLabel,
  volumePercent,
  type VideoState,
} from "../src/video.ts";
import { CONTROLLER_CODE, PIP_HELPER_CODE } from "../src/controller.ts";

test("speed steps: next/prev walk the ladder and clamp at the ends", () => {
  assert.equal(nextSpeed(1), 1.25);
  assert.equal(nextSpeed(1.25), 1.5);
  assert.equal(nextSpeed(2), 2.5);
  assert.equal(nextSpeed(3), 3);
  assert.equal(nextSpeed(0.5), 0.75);
  assert.equal(prevSpeed(1), 0.75);
  assert.equal(prevSpeed(0.5), 0.5);
  assert.equal(prevSpeed(3), 2.5);
  assert.equal(nextSpeed(1.1), 1.25); // off-ladder rates step up
  assert.equal(prevSpeed(1.1), 1);
});

test("clampSpeed bounds and rounds", () => {
  assert.equal(clampSpeed(0), 0.25);
  assert.equal(clampSpeed(99), 4);
  assert.equal(clampSpeed(Number.NaN), 1);
  assert.equal(clampSpeed(1.234), 1.23);
});

test("nearestStep snaps, ties go up", () => {
  assert.equal(nearestStep(1.1), 1);
  assert.equal(nearestStep(1.125), 1.25);
  assert.equal(nearestStep(2.9), 3);
  assert.equal(nearestStep(0.4), 0.5);
});

test("speedLabel formats whole and fractional rates", () => {
  assert.equal(speedLabel(1), "1×");
  assert.equal(speedLabel(2), "2×");
  assert.equal(speedLabel(1.25), "1.25×");
  assert.equal(speedLabel(0.5), "0.5×");
});

test("formatTime: m:ss and h:mm:ss", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(9), "0:09");
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(600), "10:00");
  assert.equal(formatTime(3661), "1:01:01");
  assert.equal(formatTime(36000), "10:00:00");
  assert.equal(formatTime(-5), "0:00");
  assert.equal(formatTime(Number.NaN), "0:00");
  assert.equal(formatTime(65.9), "1:05"); // floors
});

test("progressPercent handles live/unknown durations", () => {
  assert.equal(progressPercent(30, 60), 50);
  assert.equal(progressPercent(0, 60), 0);
  assert.equal(progressPercent(90, 60), 100);
  assert.equal(progressPercent(30, 0), 0);
  assert.equal(progressPercent(30, Number.POSITIVE_INFINITY), 0);
});

test("seekTarget clamps to the video bounds", () => {
  assert.equal(seekTarget(30, 10, 60), 40);
  assert.equal(seekTarget(5, -10, 60), 0);
  assert.equal(seekTarget(55, 10, 60), 60);
  assert.equal(seekTarget(55, 10, 0), 65); // live: no upper clamp
});

test("volume clamping and percent", () => {
  assert.equal(clampVolume(0.456), 0.46);
  assert.equal(clampVolume(2), 1);
  assert.equal(clampVolume(-1), 0);
  assert.equal(volumePercent(0.5), 50);
  assert.equal(volumePercent(1), 100);
});

test("host helpers: hostOf, hostKey, patternForHost", () => {
  assert.equal(hostOf("https://www.YouTube.com/watch?v=x"), "www.youtube.com");
  assert.equal(hostOf("not a url"), "");
  assert.equal(hostKey("https://www.youtube.com/watch"), "youtube.com");
  assert.equal(hostKey("WWW.Example.COM"), "example.com");
  assert.equal(hostKey(""), "");
  assert.equal(patternForHost("www.youtube.com"), "*://*.youtube.com/*");
  assert.equal(patternForHost(""), "");
  assert.equal(isWebUrl("https://example.com"), true);
  assert.equal(isWebUrl("ardia://settings"), false);
});

test("sanitizeState clamps a hostile bridge payload", () => {
  const state = sanitizeState({
    frameId: "f1",
    hasVideo: true,
    playing: "yes", // not a boolean -> false
    currentTime: 99999,
    duration: 120,
    playbackRate: 99,
    volume: 7,
    muted: true,
    title: "  Hello\n  world  ",
    host: "WWW.YouTube.com",
    url: "javascript:alert(1)",
    videoCount: 500,
    area: -3,
  }, 1000);
  assert.equal(state.frameId, "f1");
  assert.equal(state.playing, false);
  assert.equal(state.currentTime, 120); // clamped to duration
  assert.equal(state.playbackRate, 4);
  assert.equal(state.volume, 1);
  assert.equal(state.muted, true);
  assert.equal(state.title, "Hello world");
  assert.equal(state.host, "youtube.com");
  assert.equal(state.url, ""); // non-web url dropped
  assert.equal(state.videoCount, 64);
  assert.equal(state.area, 0);
  assert.equal(state.at, 1000);
});

test("sanitizeState: junk and live streams", () => {
  assert.deepEqual(sanitizeState(null, 5), { ...EMPTY_STATE, at: 5 });
  assert.deepEqual(sanitizeState("nope", 5), { ...EMPTY_STATE, at: 5 });
  const live = sanitizeState({ hasVideo: true, duration: Number.POSITIVE_INFINITY, currentTime: 42 }, 5);
  assert.equal(live.live, true);
  assert.equal(live.duration, 0);
  assert.equal(live.currentTime, 42);
});

test("pickBestState: playing beats paused, area breaks ties, no-video last", () => {
  const pausedBig: VideoState = { ...EMPTY_STATE, frameId: "a", hasVideo: true, playing: false, area: 900_000 };
  const playingSmall: VideoState = { ...EMPTY_STATE, frameId: "b", hasVideo: true, playing: true, area: 10_000 };
  const none: VideoState = { ...EMPTY_STATE, frameId: "c", hasVideo: false };
  assert.equal(pickBestState([pausedBig, playingSmall, none])?.frameId, "b");
  assert.equal(pickBestState([none, pausedBig])?.frameId, "a");
  assert.equal(pickBestState([]), null);
  assert.equal(rankState(none), -1);
  const pausedBigger: VideoState = { ...pausedBig, frameId: "d", area: 950_000 };
  assert.equal(pickBestState([pausedBig, pausedBigger])?.frameId, "d");
});

test("remembered speeds: sanitize drops 1x, junk, and caps the map", () => {
  const map = sanitizeRemembered({ "www.youtube.com": 1.5, "example.com": 1, "": 2, "bad.example": "fast", "vimeo.com": 99 });
  assert.deepEqual(map, { "youtube.com": 1.5, "vimeo.com": 4 });
  assert.deepEqual(sanitizeRemembered(null), {});
  const big: Record<string, number> = {};
  for (let i = 0; i < 150; i++) big[`site${i}.example`] = 1.5;
  assert.equal(Object.keys(sanitizeRemembered(big)).length, 100);
});

test("rememberSpeed: set, clear at 1x, evict at cap", () => {
  let map = rememberSpeed({}, "www.youtube.com", 1.75);
  assert.equal(rememberedFor(map, "youtube.com"), 1.75);
  assert.equal(rememberedFor(map, "https://www.youtube.com/watch"), 1.75);
  map = rememberSpeed(map, "youtube.com", 1);
  assert.equal(rememberedFor(map, "youtube.com"), null);
  assert.equal(rememberedFor(map, "unknown.example"), null);
  let full: Record<string, number> = {};
  for (let i = 0; i < 100; i++) full = rememberSpeed(full, `site${i}.example`, 1.5);
  full = rememberSpeed(full, "new.example", 2);
  assert.equal(Object.keys(full).length, 100);
  assert.equal(rememberedFor(full, "new.example"), 2);
  assert.equal(rememberedFor(full, "site0.example"), null); // oldest evicted
});

test("sanitizeCommand normalizes numeric commands", () => {
  assert.deepEqual(sanitizeCommand({ type: "set-speed", rate: 99 }), { type: "set-speed", rate: 4 });
  assert.deepEqual(sanitizeCommand({ type: "seek", delta: -99999 }), { type: "seek", delta: -3600 });
  assert.deepEqual(sanitizeCommand({ type: "seek-to", time: -5 }), { type: "seek-to", time: 0 });
  assert.deepEqual(sanitizeCommand({ type: "set-volume", volume: 2 }), { type: "set-volume", volume: 1 });
  assert.deepEqual(sanitizeCommand({ type: "toggle-play" }), { type: "toggle-play" });
});

test("in-page scripts parse and use the bridge topics", () => {
  assert.doesNotThrow(() => new Function(CONTROLLER_CODE));
  assert.doesNotThrow(() => new Function(PIP_HELPER_CODE));
  assert.match(CONTROLLER_CODE, /video-controls:state/);
  assert.match(CONTROLLER_CODE, /video-controls:command/);
  assert.match(CONTROLLER_CODE, /ardia-video-controls:pip/);
  assert.match(PIP_HELPER_CODE, /requestPictureInPicture/);
  assert.doesNotMatch(PIP_HELPER_CODE, /ardiaPluginBridge/); // MAIN world has no bridge
});
