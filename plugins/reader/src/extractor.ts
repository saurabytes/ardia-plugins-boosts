// In-page article extractor, injected as a runtime script (ISOLATED world
// so it can use the Ardia plugin bridge). Flow:
//   1. Builds a simplified DOM tree and sends it on "reader:tree".
//   2. The engine scores the tree (extract.ts) and broadcasts the winning
//      container's child-index path on "reader:pick".
//   3. This script resolves the path, walks the live DOM for blocks, and
//      sends them on "reader:article".
// The block walk mirrors blocksFromTree() in extract.ts.

export const EXTRACTOR_ID = "reader-extract";
export const TOPIC_TREE = "reader:tree";
export const TOPIC_PICK = "reader:pick";
export const TOPIC_ARTICLE = "reader:article";

export const EXTRACTOR_CODE = `(() => {
  if (window.__ardiaReaderExtract) return;
  window.__ardiaReaderExtract = true;
  var bridge = globalThis.ardiaPluginBridge;
  if (!bridge) return;

  var SKIP = { script: 1, style: 1, noscript: 1, svg: 1, iframe: 1, template: 1, link: 1, meta: 1 };
  var MAX_NODES = 4000;
  var MAX_DEPTH = 14;
  var nodeCount = 0;

  function norm(value) {
    return String(value == null ? "" : value).replace(/\\s+/g, " ").trim();
  }

  function buildTree(el, depth) {
    nodeCount += 1;
    var tag = el.tagName ? el.tagName.toLowerCase() : "";
    var node = { tag: tag, text: "", linkText: "", children: [] };
    if (tag === "img") {
      var src = el.currentSrc || el.src || "";
      try { src = new URL(src, location.href).href; } catch (e) {}
      node.src = src;
      node.alt = el.alt || "";
      return node;
    }
    var textParts = [];
    var linkParts = [];
    for (var i = 0; i < el.childNodes.length; i++) {
      var child = el.childNodes[i];
      if (child.nodeType === 3) {
        textParts.push(child.textContent || "");
      } else if (child.nodeType === 1) {
        var childTag = child.tagName.toLowerCase();
        if (SKIP[childTag]) continue;
        if (depth < MAX_DEPTH && nodeCount < MAX_NODES) {
          var subtree = buildTree(child, depth + 1);
          node.children.push(subtree);
          textParts.push(subtree.text);
          linkParts.push(subtree.linkText);
          if (childTag === "a") linkParts.push(subtree.text);
        } else {
          textParts.push(child.textContent || "");
        }
      }
    }
    node.text = norm(textParts.join(" ")).slice(0, 80000);
    node.linkText = norm(linkParts.join(" ")).slice(0, 80000);
    return node;
  }

  function findTitle() {
    var h1 = document.querySelector("article h1, main h1, h1");
    var fromH1 = h1 ? norm(h1.textContent) : "";
    if (fromH1) return fromH1;
    return norm(document.title || "");
  }

  function findByline() {
    var meta = document.querySelector('meta[name="author"], meta[property="article:author"]');
    if (meta && meta.content) return norm(meta.content).slice(0, 200);
    var el = document.querySelector('[rel="author"], .byline, [class*="byline"], address');
    if (el) return norm(el.textContent).slice(0, 200);
    return "";
  }

  function resolvePath(path) {
    var node = document.body;
    for (var i = 0; i < path.length; i++) {
      var kids = [];
      for (var j = 0; j < node.children.length; j++) {
        var childTag = node.children[j].tagName.toLowerCase();
        if (SKIP[childTag]) continue;
        kids.push(node.children[j]);
      }
      node = kids[path[i]];
      if (!node) return null;
    }
    return node;
  }

  function inSkippedSubtree(el, root) {
    var node = el;
    while (node && node !== root) {
      var tag = node.tagName ? node.tagName.toLowerCase() : "";
      if (tag === "nav" || tag === "header" || tag === "footer" || tag === "aside" || tag === "form") return true;
      node = node.parentElement;
    }
    return false;
  }

  function liText(el) {
    var parts = [];
    function walk(node) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var child = node.childNodes[i];
        if (child.nodeType === 3) {
          parts.push(child.textContent || "");
        } else if (child.nodeType === 1) {
          var tag = child.tagName.toLowerCase();
          if (tag === "ul" || tag === "ol") continue;
          walk(child);
        }
      }
    }
    walk(el);
    return norm(parts.join(" "));
  }

  function collectBlocks(root) {
    var blocks = [];
    var els = root.querySelectorAll("h2, h3, p, blockquote, li, img");
    var quoted = [];
    for (var i = 0; i < els.length && blocks.length < 400; i++) {
      var el = els[i];
      if (inSkippedSubtree(el, root)) continue;
      var tag = el.tagName.toLowerCase();
      var insideQuote = false;
      for (var q = 0; q < quoted.length; q++) {
        if (quoted[q].contains(el)) { insideQuote = true; break; }
      }
      if (insideQuote) continue;
      if (tag === "blockquote") {
        var qtext = norm(el.textContent);
        if (qtext) { blocks.push({ kind: "quote", text: qtext }); quoted.push(el); }
      } else if (tag === "h2" || tag === "h3") {
        var htext = norm(el.textContent);
        if (htext) blocks.push({ kind: tag, text: htext });
      } else if (tag === "p") {
        var ptext = norm(el.textContent);
        if (ptext.length >= 2) {
          var prev = blocks[blocks.length - 1];
          if (!(prev && prev.kind === "p" && prev.text === ptext)) blocks.push({ kind: "p", text: ptext });
        }
      } else if (tag === "li") {
        var ltext = liText(el);
        if (ltext) blocks.push({ kind: "li", text: ltext });
      } else if (tag === "img") {
        var src = el.currentSrc || el.src || "";
        try { src = new URL(src, location.href).href; } catch (e) {}
        if (/^https?:\\/\\//i.test(src)) blocks.push({ kind: "img", src: src, alt: norm(el.alt || "") });
      }
    }
    return blocks;
  }

  bridge.on("reader:pick", function (payload) {
    var path = payload && Array.isArray(payload.path) ? payload.path : null;
    var root = path ? resolvePath(path) : null;
    var blocks = root ? collectBlocks(root) : [];
    try {
      bridge.send("reader:article", { title: findTitle(), byline: findByline(), blocks: blocks });
    } catch (err) {}
  });

  try {
    var tree = buildTree(document.body, 0);
    bridge.send("reader:tree", { title: findTitle(), byline: findByline(), tree: tree });
  } catch (err) {
    try { bridge.send("reader:article", { title: findTitle(), byline: "", blocks: [] }); } catch (e) {}
  }
})();`;
