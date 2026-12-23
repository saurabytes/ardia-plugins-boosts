// Element picker injected into pages as a runtime page script (ISOLATED world,
// so it can use the Ardia plugin bridge). Two modes:
// - zap: click elements to hide them; stays active until Done/Esc.
//   Clicked elements are hidden by the page's own copy of the zaps once the
//   plugin has saved them, because registering a style mid-pick makes Ardia
//   reload its page-scripts extension, which cuts this script off.
// - style: click one element; sends selector candidates back for a CSS rule.
// The script also stays idle on boosted sites, so a pick can start without a
// reload. It starts only when a message names this page, and answers which
// zaps still match.

import { LAYER_CODE, ZAP_LAYER } from "./boosts.ts";

export const PICKER_ID = "boosts-picker";
export const TOPIC_PICK_START = "boosts:pick-start";
export const TOPIC_PICK_READY = "boosts:pick-ready";
export const TOPIC_PICKED = "boosts:picked";
export const TOPIC_PICK_DONE = "boosts:pick-done";
export const TOPIC_PICK_APPLIED = "boosts:pick-applied";
export const TOPIC_PICK_FAILED = "boosts:pick-failed";
export const TOPIC_PICK_STOP = "boosts:pick-stop";
export const TOPIC_PICK_PROBE = "boosts:pick-probe";
export const TOPIC_PICK_ALIVE = "boosts:pick-alive";
export const TOPIC_UNPICK = "boosts:unpick";
export const TOPIC_ZAP_CHECK = "boosts:zap-check";
export const TOPIC_ZAP_COUNTS = "boosts:zap-counts";

export const PICKER_CODE = `${LAYER_CODE}
(() => {
  // The resident script and a pick's own can both land on a page.
  if (window.__ardiaBoostsPicker && window.__ardiaBoostsPicker.alive()) return;
  var me = Date.now().toString(36) + Math.random().toString(36).slice(2);
  var bridge = globalThis.ardiaPluginBridge;
  var mode = "zap";
  var active = false;
  var started = false;
  var box = null;
  var bar = null;
  var barText = null;
  var undoButton = null;
  var current = null;
  // The innermost element under the pointer, and the way down from current.
  var under = null;
  var trail = [];
  var zapped = 0;
  var waiting = null;
  var waitTimer = null;
  var aliveTimer = null;
  var frame = null;
  var zoom = null;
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
      // A new pick on this page takes the style over.
      if (!hideStyle || active) return;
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
    if (typeof payload.added === "number") zapped = payload.added;
    showUndo();
    if (payload.restored !== undefined) {
      pointAt(null);
      setBarText("Restored " + payload.restored + " \\u00b7 " + KEYS + " \\u00b7 Esc finishes");
      return;
    }
    if (!waiting) return;
    if (payload.selectors.indexOf(waiting.selector) === -1) return;
    setBarText("Hid " + waiting.label + " \\u00b7 " + KEYS + " \\u00b7 Esc finishes");
    settle();
    pointAt(null);
  }

  function onFailed(payload) {
    if (!active || !waiting) return;
    settle();
    setBarText((payload && payload.message) || "That element could not be hidden.");
  }

  function setBarText(text) {
    if (barText) barText.textContent = text;
  }

  function showUndo() {
    if (undoButton) undoButton.style.display = mode === "zap" && zapped > 0 ? "" : "none";
  }

  function barButton(text, colors, action) {
    var button = document.createElement("button");
    button.textContent = text;
    button.style.cssText = colors + "border:0;border-radius:999px;padding:5px 14px;font:600 13px system-ui,sans-serif;cursor:pointer;flex:none;white-space:nowrap;";
    button.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); action(); }, true);
    return button;
  }

  function ensureUi() {
    if (box) return;
    box = document.createElement("div");
    box.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #ff5c39;background:rgba(255,92,57,0.12);border-radius:4px;display:none;box-sizing:border-box;";
    bar = document.createElement("div");
    bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:2147483647;background:#14181d;color:#ffffff;padding:8px 8px 8px 16px;border-radius:22px;font:13px system-ui,sans-serif;box-shadow:0 4px 24px rgba(0,0,0,0.35);display:flex;align-items:center;gap:8px;width:max-content;max-width:92vw;box-sizing:border-box;";
    barText = document.createElement("span");
    // On a narrow page the hint wraps and the buttons keep their size.
    barText.style.cssText = "min-width:0;overflow-wrap:anywhere;";
    undoButton = barButton("Undo", "background:#39414a;color:#ffffff;", function () {
      try { bridge && bridge.send("boosts:unpick", { host: location.host }); } catch (err) {}
    });
    undoButton.style.display = "none";
    bar.appendChild(barText);
    bar.appendChild(undoButton);
    bar.appendChild(barButton("Done", "background:#ff5c39;color:#ffffff;", finish));
    document.documentElement.appendChild(box);
    document.documentElement.appendChild(bar);
  }

  function isUi(el) {
    return el === box || el === bar || Boolean(bar && bar.contains(el));
  }

  // The page's zoom (a boost's Size sets one) would also scale the box and the
  // bar, while element positions are already in screen pixels. Cancel it.
  function cancelZoom() {
    var next = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    if (next === zoom) return;
    zoom = next;
    box.style.zoom = bar.style.zoom = String(1 / next);
  }

  // Follow the element while the page scrolls, resizes or moves things.
  function follow() {
    if (!active) return;
    if (current && !current.isConnected) pointAt(null);
    else highlight();
    frame = requestAnimationFrame(follow);
  }

  function highlight() {
    if (!box) return;
    cancelZoom();
    if (!current) { box.style.display = "none"; return; }
    var r = current.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
  }

  // Moving within the same innermost element keeps a widened selection.
  function pointAt(el) {
    if (el !== under) { under = el; current = el; trail = []; }
    highlight();
  }

  function widen() {
    var parent = current && current.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement || isUi(parent)) return;
    trail.push(current);
    current = parent;
    highlight();
  }

  function narrow() {
    var next = trail.pop() || (current && current.firstElementChild);
    if (!next || isUi(next)) return;
    current = next;
    highlight();
  }

  function onMove(e) {
    if (!active || !box) return;
    var el = document.elementFromPoint(e.clientX, e.clientY);
    pointAt(el && !isUi(el) ? el : null);
    if (current && mode !== "zap") setBarText(hint());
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
    var hit = document.elementFromPoint(e.clientX, e.clientY);
    if (hit) pointAt(hit);
    var el = current || e.target;
    if (!el || isUi(el) || el === document.body || el === document.documentElement) return;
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

  // Same as the up arrow, for when the panel still has the keyboard.
  function onContextMenu(e) {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    if (isUi(e.target)) return;
    var hit = document.elementFromPoint(e.clientX, e.clientY);
    if (hit) pointAt(hit);
    widen();
  }

  function onKey(e) {
    if (!active) return;
    if (e.key === "Escape") { e.preventDefault(); finish(); return; }
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.metaKey || e.ctrlKey || e.altKey) return;
    // Keep the page from scrolling under the selection.
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "ArrowUp") widen();
    else narrow();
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

  var KEYS = "\\u2191 or right-click: bigger, \\u2193 smaller";

  function hint() {
    if (mode === "style") return "Style: click an element \\u00b7 " + KEYS + " \\u00b7 Esc cancels";
    if (mode === "copy") return "Copy styles: click an element \\u00b7 " + KEYS + " \\u00b7 Esc cancels";
    return "Zap: click to hide \\u00b7 " + KEYS + " \\u00b7 Esc finishes";
  }

  function start(nextMode) {
    if (nextMode === "style" || nextMode === "zap" || nextMode === "copy") mode = nextMode;
    started = true;
    if (!active) zapped = 0;
    ensureUi();
    setBarText(hint());
    showUndo();
    if (active) return;
    active = true;
    document.addEventListener("mousemove", onMove, true);
    BLOCKED.forEach(function (type) { document.addEventListener(type, block, true); });
    document.addEventListener("click", onClick, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("keydown", onKey, true);
    follow();
    aliveTimer = setInterval(function () { if (!connected()) stop(); }, 500);
  }

  function stop() {
    active = false;
    settle();
    clearInterval(aliveTimer);
    cancelAnimationFrame(frame);
    document.removeEventListener("mousemove", onMove, true);
    BLOCKED.forEach(function (type) { document.removeEventListener(type, block, true); });
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("keydown", onKey, true);
    if (box) box.remove();
    if (bar) bar.remove();
    box = null; bar = null; zoom = null; barText = null; undoButton = null; current = null; under = null; trail = [];
    if (hideStyle) handOver();
  }

  function finish() {
    var count = zapped;
    stop();
    try { bridge && bridge.send("boosts:pick-done", { mode: mode, zapped: count, host: location.host }); } catch (err) {}
  }

  function visible() {
    return document.visibilityState !== "hidden";
  }

  // Whether a message about url is meant for this page. Ardia may report a tab
  // without its scheme.
  function here(url) {
    if (!visible() || typeof url !== "string") return false;
    var href = location.href;
    if (href === url || href === url + "/") return true;
    if (/^[a-z]+:\\/\\//i.test(url)) return false;
    var rest = href.replace(/^https?:\\/\\//, "");
    return rest === url || rest === url + "/";
  }

  function send(topic, payload) {
    try { bridge && bridge.send(topic, payload); } catch (err) {}
  }

  function announce() {
    send("boosts:pick-ready", { host: location.host, id: me, href: location.href, visible: visible() });
  }

  window.__ardiaBoostsPicker = { alive: connected, stop: stop };
  try {
    if (bridge) {
      bridge.on("boosts:pick-probe", function (payload) {
        if (payload && here(payload.url)) send("boosts:pick-alive", { request: payload.request, id: me });
      });
      // Messages reach every tab; only the one naming this page starts it.
      bridge.on("boosts:pick-start", function (payload) { if (payload && payload.to === me) start(payload.mode); });
      bridge.on("boosts:pick-applied", onApplied);
      bridge.on("boosts:pick-failed", onFailed);
      bridge.on("boosts:pick-stop", function () { if (active) stop(); });
      bridge.on("boosts:zap-check", function (payload) {
        if (!payload || !Array.isArray(payload.selectors) || !here(payload.url)) return;
        var counts = {};
        payload.selectors.forEach(function (s) { counts[s] = countMatches(s); });
        send("boosts:zap-counts", { request: payload.request, counts: counts });
      });
      announce();
    }
  } catch (err) {}
  setTimeout(function () { if (!started) announce(); }, 800);
})();`;
