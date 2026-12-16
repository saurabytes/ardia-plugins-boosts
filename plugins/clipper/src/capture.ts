// Capture script injected into pages as a runtime page script (ISOLATED
// world, so it can use the Ardia plugin bridge). Extracts the selection and
// the readable main text, then sends both to the plugin over the bridge.
//
// Flow: the engine registers this script for the active tab's site and
// reloads the tab (runtime scripts apply on navigation only). On load the
// script sends "clipper:capture-ready"; the plugin answers with
// "clipper:capture-start" {mode}; the script extracts and replies
// "clipper:captured". A fallback timer captures once even if the start
// message is missed.

export const CAPTURE_ID = "clipper-capture";
export const TOPIC_CAPTURE_START = "clipper:capture-start";
export const TOPIC_CAPTURE_READY = "clipper:capture-ready";
export const TOPIC_CAPTURED = "clipper:captured";

export const CAPTURE_CODE = `(() => {
  var bridge = globalThis.ardiaPluginBridge;
  var MAX_TEXT = 20000;
  var captured = false;
  var mode = "page";

  function textOf(el) {
    return ((el && (el.innerText || el.textContent)) || "").trim();
  }

  function linkRatio(el) {
    var total = textOf(el).length;
    if (!total) return 1;
    var links = el.querySelectorAll ? el.querySelectorAll("a") : [];
    var linked = 0;
    for (var i = 0; i < links.length; i++) linked += textOf(links[i]).length;
    return Math.min(1, linked / total);
  }

  function bestBlock() {
    var preferred = document.querySelectorAll("article, main, [role='main']");
    var best = null;
    var bestLen = 0;
    for (var i = 0; i < preferred.length; i++) {
      var len = textOf(preferred[i]).length;
      if (len > bestLen) { best = preferred[i]; bestLen = len; }
    }
    if (best && bestLen >= 200) return best;
    var blocks = document.querySelectorAll("div, section");
    var bestScore = 0;
    for (var j = 0; j < blocks.length; j++) {
      var el = blocks[j];
      var textLen = textOf(el).length;
      if (textLen < 200) continue;
      var score = textLen * (1 - linkRatio(el));
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return best || document.body;
  }

  function extractMainText() {
    var root = bestBlock();
    if (!root) return "";
    var nodes = root.querySelectorAll ? root.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li, blockquote, pre") : [];
    var parts = [];
    var seen = {};
    for (var i = 0; i < nodes.length; i++) {
      var text = textOf(nodes[i]).replace(/\\s+/g, " ");
      if (!text || seen[text]) continue;
      seen[text] = true;
      var tag = nodes[i].tagName.toLowerCase();
      if (tag === "li") text = "- " + text;
      else if (tag.charAt(0) === "h") text = "## " + text;
      parts.push(text);
    }
    var joined = parts.length ? parts.join("\\n\\n") : textOf(root);
    if (joined.length > MAX_TEXT) joined = joined.slice(0, MAX_TEXT);
    return joined;
  }

  function capture() {
    if (captured) return;
    captured = true;
    var selection = "";
    try { selection = String(window.getSelection() || ""); } catch (e) {}
    var payload = {
      mode: mode,
      title: document.title || "",
      url: location.href,
      selection: selection.slice(0, MAX_TEXT),
      mainText: extractMainText(),
      host: location.host
    };
    try { bridge && bridge.send("clipper:captured", payload); } catch (e) {}
  }

  if (window.__ardiaClipperCapture) {
    window.__ardiaClipperCapture.restart();
    return;
  }
  window.__ardiaClipperCapture = {
    restart: function () {
      captured = false;
      try { bridge && bridge.send("clipper:capture-ready", { host: location.host }); } catch (e) {}
    }
  };
  try {
    if (bridge) {
      bridge.on("clipper:capture-start", function (payload) {
        if (payload && (payload.mode === "page" || payload.mode === "selection")) mode = payload.mode;
        capture();
      });
      bridge.send("clipper:capture-ready", { host: location.host });
    }
  } catch (e) {}
  setTimeout(capture, 900);
})();`;
