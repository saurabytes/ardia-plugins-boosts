// Element picker injected into pages as a runtime page script (ISOLATED world,
// so it can use the Ardia plugin bridge). Two modes:
// - zap: click elements to hide them; stays active until Done/Esc.
//   Clicked elements are hidden by the page's own copy of the zaps once the
//   plugin has saved them, because registering a style mid-pick makes Ardia
//   reload its page-scripts extension, which cuts this script off.
// - style: click one element; sends selector candidates back for a CSS rule.

import { ZAP_LAYER, ZAP_LAYER_CODE } from "./boosts.ts";

export const PICKER_ID = "boosts-picker";
export const TOPIC_PICK_START = "boosts:pick-start";
export const TOPIC_PICK_READY = "boosts:pick-ready";
export const TOPIC_PICKED = "boosts:picked";
export const TOPIC_PICK_DONE = "boosts:pick-done";
export const TOPIC_PICK_APPLIED = "boosts:pick-applied";
export const TOPIC_PICK_FAILED = "boosts:pick-failed";
export const TOPIC_PICK_STOP = "boosts:pick-stop";

export const PICKER_CODE = `${ZAP_LAYER_CODE}
(() => {
  if (window.__ardiaBoostsPicker) { window.__ardiaBoostsPicker.restart(); return; }
  var bridge = globalThis.ardiaPluginBridge;
  var mode = "zap";
  var active = false;
  var finished = false;
  var box = null;
  var bar = null;
  var barText = null;
  var current = null;
  var zapped = 0;
  var waiting = null;
  var waitTimer = null;
  var aliveTimer = null;
  var hideStyle = null;
  var hidden = [];

  function esc(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
  }

  function classList(el) {
    var out = [];
    if (!el.classList) return out;
    for (var i = 0; i < el.classList.length && out.length < 3; i++) {
      var name = el.classList[i];
      if (/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(name)) out.push(name);
    }
    return out;
  }

  function countMatches(selector) {
    try { return document.querySelectorAll(selector).length; } catch (e) { return 0; }
  }

  function idSelector(el) {
    if (!el.id) return null;
    var selector = "#" + esc(el.id);
    return countMatches(selector) === 1 ? selector : null;
  }

  function classSelector(el) {
    var classes = classList(el);
    if (!classes.length) return null;
    return el.tagName.toLowerCase() + classes.map(function (c) { return "." + esc(c); }).join("");
  }

  function pathSelector(el) {
    var path = [];
    var node = el;
    while (node && node !== document.body && node !== document.documentElement && path.length < 6) {
      var sel = node.tagName.toLowerCase();
      var classes = classList(node);
      if (classes.length) sel += classes.map(function (c) { return "." + esc(c); }).join("");
      var parent = node.parentElement;
      if (parent) {
        var sameTag = [];
        for (var i = 0; i < parent.children.length; i++) {
          if (parent.children[i].tagName === node.tagName) sameTag.push(parent.children[i]);
        }
        if (sameTag.length > 1) sel += ":nth-of-type(" + (sameTag.indexOf(node) + 1) + ")";
      }
      path.unshift(sel);
      if (countMatches(path.join(" > ")) === 1) break;
      node = node.parentElement;
    }
    return path.join(" > ");
  }

  function candidatesFor(el) {
    var seen = {};
    var out = [];
    function add(selector, kind) {
      if (!selector || seen[selector]) return;
      seen[selector] = true;
      out.push({ selector: selector, kind: kind, count: countMatches(selector) });
    }
    add(idSelector(el), "id");
    add(pathSelector(el), "path");
    add(classSelector(el), "class");
    return out;
  }

  function labelFor(el) {
    var text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40);
    var base = el.tagName.toLowerCase();
    var classes = classList(el);
    if (classes.length) base += "." + classes[0];
    return text ? base + " \\u2014 " + text : base;
  }

  // A content script loses its extension when Ardia reloads it.
  function connected() {
    if (typeof chrome === "undefined" || !chrome.runtime) return typeof chrome === "undefined";
    try { return Boolean(chrome.runtime.id); } catch (e) { return false; }
  }

  function hide(selectors) {
    hidden = selectors;
    if (!hideStyle) {
      hideStyle = document.createElement("style");
      (document.head || document.documentElement).appendChild(hideStyle);
    }
    hideStyle.textContent = selectors.map(function (s) { return "@layer ${ZAP_LAYER} {\\n" + s + " {\\n  display: none !important;\\n}\\n}"; }).join("\\n");
  }

  // After the pick, keep elements hidden until the boost's own style arrives.
  function handOver() {
    var left = 40;
    function check() {
      if (!hideStyle) return;
      var styles = document.querySelectorAll("style[data-ardia-plugin-style-id]");
      var css = "";
      for (var i = 0; i < styles.length; i++) css += styles[i].textContent;
      var arrived = hidden.every(function (s) { return css.indexOf(s + " {") !== -1; });
      left -= 1;
      if (arrived || left <= 0) { hideStyle.remove(); hideStyle = null; return; }
      setTimeout(check, 250);
    }
    check();
  }

  function settle() {
    waiting = null;
    clearTimeout(waitTimer);
  }

  function onApplied(payload) {
    if (!active || mode !== "zap" || !payload || !Array.isArray(payload.selectors)) return;
    hide(payload.selectors);
    if (!waiting) return;
    if (payload.selectors.indexOf(waiting.selector) === -1) return;
    zapped += 1;
    setBarText("Hid " + waiting.label + " \\u00b7 click more, or Done \\u00b7 Esc finishes");
    settle();
    current = null;
    if (box) box.style.display = "none";
  }

  function onFailed(payload) {
    if (!active || !waiting) return;
    settle();
    setBarText((payload && payload.message) || "That element could not be hidden.");
  }

  function setBarText(text) {
    if (barText) barText.textContent = text;
  }

  function ensureUi() {
    if (box) return;
    box = document.createElement("div");
    box.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #ff5c39;background:rgba(255,92,57,0.12);border-radius:4px;display:none;box-sizing:border-box;";
    bar = document.createElement("div");
    bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:2147483647;background:#14181d;color:#ffffff;padding:8px 8px 8px 16px;border-radius:999px;font:13px system-ui,sans-serif;box-shadow:0 4px 24px rgba(0,0,0,0.35);display:flex;align-items:center;gap:12px;max-width:92vw;";
    barText = document.createElement("span");
    var done = document.createElement("button");
    done.textContent = "Done";
    done.style.cssText = "background:#ff5c39;color:#ffffff;border:0;border-radius:999px;padding:5px 14px;font:600 13px system-ui,sans-serif;cursor:pointer;";
    done.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); finish(); }, true);
    bar.appendChild(barText);
    bar.appendChild(done);
    document.documentElement.appendChild(box);
    document.documentElement.appendChild(bar);
  }

  function onMove(e) {
    if (!active || !box) return;
    var el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === box || el === bar || (bar && bar.contains(el))) {
      box.style.display = "none";
      current = null;
      return;
    }
    current = el;
    var r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
    if (mode === "style") {
      setBarText("Style: click an element to create a CSS rule \\u00b7 Esc cancels");
    }
    if (mode === "copy") {
      setBarText("Copy styles: click an element to copy its styles into a rule \\u00b7 Esc cancels");
    }
  }

  var BLOCKED = ["pointerdown", "pointerup", "mousedown", "mouseup"];

  function block(e) {
    if (!active) return;
    if (bar && bar.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function onClick(e) {
    if (!active) return;
    if (bar && bar.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    var el = document.elementFromPoint(e.clientX, e.clientY) || current || e.target;
    if (!el || el === box || el === document.body || el === document.documentElement) return;
    var label = labelFor(el);
    if (mode === "copy") {
      var copyCandidates = candidatesFor(el);
      var css = computedCss(el);
      stop();
      try { bridge && bridge.send("boosts:picked", { mode: "copy", candidates: copyCandidates, css: css, label: label, host: location.host }); } catch (err) {}
      return;
    }
    if (mode === "style") {
      var candidates = candidatesFor(el);
      stop();
      try { bridge && bridge.send("boosts:picked", { mode: "style", candidates: candidates, label: label, host: location.host }); } catch (err) {}
      return;
    }
    var specific = idSelector(el) || pathSelector(el);
    var related = classSelector(el);
    var relatedCount = related ? countMatches(related) : 0;
    settle();
    waiting = { selector: specific, label: label };
    waitTimer = setTimeout(function () {
      onFailed({ message: "That zap was not saved. Press Done, then zap again." });
    }, 4000);
    setBarText("Hiding " + label + "\\u2026");
    try {
      if (!bridge) throw new Error("no bridge");
      bridge.send("boosts:picked", {
        mode: "zap",
        selector: specific,
        relatedSelector: related && related !== specific ? related : null,
        relatedCount: relatedCount,
        label: label,
        host: location.host
      });
    } catch (err) {
      onFailed({ message: "That zap was not saved. Press Done, then zap again." });
    }
  }

  function onKey(e) {
    if (!active) return;
    if (e.key === "Escape") { e.preventDefault(); finish(); }
  }

  function computedCss(el) {
    var props = [
      "display", "position", "color", "background-color", "background-image",
      "font-family", "font-size", "font-weight", "font-style", "line-height",
      "letter-spacing", "text-align", "text-transform", "text-decoration-line",
      "margin-top", "margin-right", "margin-bottom", "margin-left",
      "padding-top", "padding-right", "padding-bottom", "padding-left",
      "border-top-width", "border-top-style", "border-top-color",
      "border-right-width", "border-right-style", "border-right-color",
      "border-bottom-width", "border-bottom-style", "border-bottom-color",
      "border-left-width", "border-left-style", "border-left-color",
      "border-radius", "box-shadow", "opacity", "visibility", "cursor",
      "overflow", "vertical-align", "white-space"
    ];
    var style = window.getComputedStyle(el);
    var lines = [];
    for (var i = 0; i < props.length; i++) {
      var value = style.getPropertyValue(props[i]);
      if (!value) continue;
      if (props[i] === "background-image" && value === "none") continue;
      if (props[i] === "box-shadow" && value === "none") continue;
      lines.push(props[i] + ": " + value + ";");
    }
    return lines.join("\\n").slice(0, 4000);
  }

  function start(nextMode) {
    if (nextMode === "style" || nextMode === "zap" || nextMode === "copy") mode = nextMode;
    ensureUi();
    setBarText(mode === "style"
      ? "Style: click an element to create a CSS rule \\u00b7 Esc cancels"
      : mode === "copy"
        ? "Copy styles: click an element to copy its styles into a rule \\u00b7 Esc cancels"
        : "Zap: click elements to hide them \\u00b7 Esc finishes");
    if (active) return;
    active = true;
    document.addEventListener("mousemove", onMove, true);
    BLOCKED.forEach(function (type) { document.addEventListener(type, block, true); });
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    aliveTimer = setInterval(function () { if (!connected()) stop(); }, 500);
  }

  // Every pick reloads its tab, so a page whose pick has ended ignores later
  // start messages, which are meant for other tabs.
  function stop() {
    active = false;
    finished = true;
    settle();
    clearInterval(aliveTimer);
    document.removeEventListener("mousemove", onMove, true);
    BLOCKED.forEach(function (type) { document.removeEventListener(type, block, true); });
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    if (box) box.remove();
    if (bar) bar.remove();
    box = null; bar = null; barText = null; current = null;
    if (hideStyle) handOver();
  }

  function finish() {
    var count = zapped;
    zapped = 0;
    stop();
    try { bridge && bridge.send("boosts:pick-done", { mode: mode, zapped: count, host: location.host }); } catch (err) {}
  }

  window.__ardiaBoostsPicker = { restart: function () { finished = false; start(mode); }, stop: stop, start: start };
  try {
    if (bridge) {
      bridge.on("boosts:pick-start", function (payload) { if (!finished) start(payload && payload.mode); });
      bridge.on("boosts:pick-applied", onApplied);
      bridge.on("boosts:pick-failed", onFailed);
      bridge.on("boosts:pick-stop", function () { if (active) stop(); });
      bridge.send("boosts:pick-ready", { host: location.host });
    }
  } catch (err) {}
  setTimeout(function () {
    if (!active && !finished) {
      try { bridge && bridge.send("boosts:pick-ready", { host: location.host }); } catch (err) {}
    }
  }, 800);
})();`;
