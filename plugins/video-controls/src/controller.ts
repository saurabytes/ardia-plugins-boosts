// In-page controller scripts, injected as runtime page scripts.
//
// The main controller runs in the ISOLATED world (only ISOLATED scripts get
// the Ardia plugin bridge — verified in Ardia's scripts.rs) in every frame,
// finds the frame's primary <video> (playing first, then largest rendered
// area), reports state over the bridge, and executes commands addressed to
// its frameId.
//
// Picture-in-picture needs a MAIN-world call in practice (the PiP API wants
// the page's own context + user activation), so a tiny MAIN-world helper
// listens for a DOM CustomEvent from the ISOLATED controller and calls
// video.requestPictureInPicture() itself, reporting back via another event.

export const CONTROLLER_ID = "video-controls-controller";
export const PIP_HELPER_ID = "video-controls-pip";
export const TOPIC_STATE = "video-controls:state";
export const TOPIC_COMMAND = "video-controls:command";
export const TOPIC_READY = "video-controls:ready";

export const CONTROLLER_CODE = `(() => {
  var bridge = globalThis.ardiaPluginBridge;
  if (window.__ardiaVideoControls) { window.__ardiaVideoControls.report(); return; }

  var frameId = "f" + Math.random().toString(36).slice(2, 10);
  var lastRate = 1;

  function videos() {
    try { return Array.prototype.slice.call(document.querySelectorAll("video")); } catch (e) { return []; }
  }

  function areaOf(v) {
    try {
      var r = v.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return 0;
      var style = window.getComputedStyle ? window.getComputedStyle(v) : null;
      if (style && (style.display === "none" || style.visibility === "hidden")) return 0;
      return r.width * r.height;
    } catch (e) { return 0; }
  }

  function primary() {
    var list = videos();
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var area = areaOf(v);
      if (area <= 0 && list.length > 1) continue;
      var score = (!v.paused && !v.ended ? 1e12 : 0) + area;
      if (score > bestScore) { bestScore = score; best = v; }
    }
    return best || list[0] || null;
  }

  function titleOf(v) {
    try {
      var t = (v && (v.getAttribute("title") || v.getAttribute("aria-label"))) || "";
      if (t) return t;
      var heading = document.querySelector("h1");
      if (heading && heading.textContent) return heading.textContent.trim();
      return document.title || "";
    } catch (e) { return document.title || ""; }
  }

  function stateOf() {
    var list = videos();
    var v = primary();
    if (!v) {
      return { frameId: frameId, hasVideo: false, playing: false, currentTime: 0, duration: 0, live: false,
        playbackRate: 1, volume: 1, muted: false, loop: false, pip: false,
        title: document.title || "", host: location.host, url: location.href, videoCount: 0, area: 0 };
    }
    var duration = (typeof v.duration === "number" && isFinite(v.duration)) ? v.duration : 0;
    return {
      frameId: frameId,
      hasVideo: true,
      playing: !v.paused && !v.ended,
      currentTime: (typeof v.currentTime === "number" && isFinite(v.currentTime)) ? v.currentTime : 0,
      duration: duration,
      live: v.duration === Infinity,
      playbackRate: (typeof v.playbackRate === "number" && isFinite(v.playbackRate)) ? v.playbackRate : 1,
      volume: (typeof v.volume === "number" && isFinite(v.volume)) ? v.volume : 1,
      muted: !!v.muted,
      loop: !!v.loop,
      pip: !!(document.pictureInPictureElement && document.pictureInPictureElement === v),
      title: titleOf(v),
      host: location.host,
      url: location.href,
      videoCount: list.length,
      area: areaOf(v)
    };
  }

  function report() {
    try { bridge && bridge.send("video-controls:state", stateOf()); } catch (e) {}
  }

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  function run(cmd) {
    if (!cmd || typeof cmd.type !== "string") return;
    if (cmd.frameId && cmd.frameId !== frameId) return;
    var v = primary();
    if (cmd.type === "request-state") { report(); return; }
    if (!v) { report(); return; }
    try {
      if (cmd.type === "toggle-play") {
        if (v.paused || v.ended) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
        else v.pause();
      } else if (cmd.type === "set-speed") {
        lastRate = clamp(Number(cmd.rate) || 1, 0.25, 4);
        v.playbackRate = lastRate;
      } else if (cmd.type === "speed-up" || cmd.type === "speed-down") {
        var steps = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
        var cur = v.playbackRate || 1;
        var next = cur;
        if (cmd.type === "speed-up") { for (var i = 0; i < steps.length; i++) { if (steps[i] > cur + 0.001) { next = steps[i]; break; } } }
        else { for (var j = steps.length - 1; j >= 0; j--) { if (steps[j] < cur - 0.001) { next = steps[j]; break; } } }
        lastRate = next;
        v.playbackRate = next;
      } else if (cmd.type === "seek") {
        var max = isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
        v.currentTime = clamp((v.currentTime || 0) + (Number(cmd.delta) || 0), 0, max);
      } else if (cmd.type === "seek-to") {
        var max2 = isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
        v.currentTime = clamp(Number(cmd.time) || 0, 0, max2);
      } else if (cmd.type === "toggle-mute") {
        v.muted = !v.muted;
      } else if (cmd.type === "set-volume") {
        v.volume = clamp(Number(cmd.volume), 0, 1);
        if (v.volume > 0) v.muted = false;
      } else if (cmd.type === "toggle-loop") {
        v.loop = !v.loop;
      } else if (cmd.type === "request-pip") {
        try { document.dispatchEvent(new CustomEvent("ardia-video-controls:pip", { detail: { frameId: frameId } })); } catch (e) {}
        // Fallback: try directly from the isolated world too.
        setTimeout(function () {
          try {
            if (document.pictureInPictureElement === v) return;
            if (v.requestPictureInPicture) { var q = v.requestPictureInPicture(); if (q && q.catch) q.catch(function () {}); }
          } catch (e) {}
          report();
        }, 350);
        return;
      }
    } catch (e) {}
    setTimeout(report, 60);
  }

  window.__ardiaVideoControls = { report: report };

  // Some players (YouTube included) reset playbackRate on their own; if we
  // set a non-default rate, re-assert it when the player stomps it back.
  document.addEventListener("ratechange", function (event) {
    try {
      var v = primary();
      if (v && event.target === v && lastRate !== 1 && Math.abs(v.playbackRate - lastRate) > 0.001) {
        v.playbackRate = lastRate;
      }
    } catch (e) {}
  }, true);

  document.addEventListener("ardia-video-controls:pip-done", function () { report(); });

  try {
    if (bridge) {
      bridge.on("video-controls:command", run);
      bridge.send("video-controls:ready", { frameId: frameId, host: location.host });
    }
  } catch (e) {}
  report();
  setInterval(report, 5000);
})();`;

// MAIN-world PiP helper: no bridge access in MAIN world, so it talks to the
// ISOLATED controller through DOM CustomEvents (shared DOM, separate JS).
export const PIP_HELPER_CODE = `(() => {
  if (window.__ardiaVideoControlsPip) return;
  window.__ardiaVideoControlsPip = true;
  document.addEventListener("ardia-video-controls:pip", function () {
    try {
      var list = document.querySelectorAll("video");
      var best = null;
      var bestScore = -1;
      for (var i = 0; i < list.length; i++) {
        var v = list[i];
        var r = v.getBoundingClientRect ? v.getBoundingClientRect() : { width: 0, height: 0 };
        var score = (!v.paused && !v.ended ? 1e12 : 0) + r.width * r.height;
        if (score > bestScore) { bestScore = score; best = v; }
      }
      if (!best) return;
      if (document.pictureInPictureElement === best) {
        if (document.exitPictureInPicture) document.exitPictureInPicture();
      } else if (best.requestPictureInPicture) {
        var p = best.requestPictureInPicture();
        if (p && p.catch) p.catch(function () {});
      }
      setTimeout(function () {
        try { document.dispatchEvent(new CustomEvent("ardia-video-controls:pip-done")); } catch (e) {}
      }, 250);
    } catch (e) {}
  });
})();`;
