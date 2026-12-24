import assert from "node:assert/strict";
import test from "node:test";
import {
  LAYER_CODE,
  LIMITS,
  applyPreset,
  boostsForUrl,
  defaultBoost,
  fontSizeDeclaration,
  generateCss,
  generateJs,
  hasPreset,
  hostOf,
  isWebUrl,
  luminance,
  makeBoostId,
  matchPattern,
  parseWebUrl,
  parseDeclarationLines,
  patternForHost,
  readableTextOn,
  removePreset,
  sanitizeBoost,
  shuffleBoost,
  themeSpecFor,
  upsertDeclaration,
  validatePattern,
  validDeclaration,
  validSelector,
  withSubdomains,
} from "../src/boosts.ts";
import { PICKER_CODE, TOPIC_PICK_APPLIED } from "../src/picker.ts";

test("validatePattern mirrors Ardia rules", () => {
  assert.equal(validatePattern("*://*/*").ok, true);
  assert.equal(validatePattern("https://*.example.com/*").ok, true);
  assert.equal(validatePattern("https://example.com:8443/path/*").ok, true);
  assert.equal(validatePattern("https://example.com").ok, false);
  assert.equal(validatePattern("<all_urls>").ok, false);
  assert.equal(validatePattern("file:///tmp/*").ok, false);
  assert.equal(validatePattern("https://example.com:99999/*").ok, false);
  assert.equal(validatePattern("https://exa mple.com/*").ok, false);
  assert.equal(validatePattern("").ok, false);
});

test("matchPattern handles scheme, host wildcards, ports, and paths", () => {
  assert.equal(matchPattern("*://*.example.com/*", "https://www.example.com/a"), true);
  assert.equal(matchPattern("*://*.example.com/*", "https://example.com/a"), true);
  assert.equal(matchPattern("*://*.example.com/*", "https://other.com/a"), false);
  assert.equal(matchPattern("https://example.com/*", "http://example.com/a"), false);
  assert.equal(matchPattern("*://example.com/docs/*", "https://example.com/docs/intro"), true);
  assert.equal(matchPattern("*://example.com/docs/*", "https://example.com/blog/intro"), false);
  assert.equal(matchPattern("*://example.com:8443/*", "https://example.com:8443/x"), true);
  assert.equal(matchPattern("*://example.com:8443/*", "https://example.com/x"), false);
  assert.equal(matchPattern("*://*/*", "https://anything.example/x?y=1"), true);
  assert.equal(matchPattern("*://*/*", "about:blank"), false);
});

test("patternForHost strips www for subdomain patterns", () => {
  assert.equal(patternForHost("www.wikipedia.org", true), "*://*.wikipedia.org/*");
  assert.equal(patternForHost("www.wikipedia.org", false), "*://www.wikipedia.org/*");
  assert.equal(withSubdomains("*://*.example.com/*", false), "*://example.com/*");
  assert.equal(withSubdomains("*://example.com/*", true), "*://*.example.com/*");
});

test("makeBoostId is slugified, suffixed, and unique", () => {
  const taken = new Set(["my-boost-ab12"]);
  assert.equal(makeBoostId("My Boost!", taken, "ab12"), "my-boost-ab12-2");
  assert.equal(makeBoostId("GitHub", new Set(), "zz"), "github-zz");
});

test("selector and declaration validation rejects CSS breakouts", () => {
  assert.equal(validSelector("#sidebar .ad"), true);
  assert.equal(validSelector("body"), false);
  assert.equal(validSelector("div { color: red }"), false);
  assert.equal(validSelector("div;span"), false);
  assert.equal(validDeclaration("color: red !important;"), true);
  assert.equal(validDeclaration("color: red"), true);
  assert.equal(validDeclaration("color red"), false);
  assert.equal(validDeclaration("} body { display:none"), false);
});

test("upsertDeclaration replaces the same property", () => {
  const list = upsertDeclaration(["color: red;"], "color: blue !important");
  assert.deepEqual(list, ["color: blue !important;"]);
  const sized = fontSizeDeclaration(["font-size: 110% !important;"], 10);
  assert.equal(sized, "font-size: 120% !important;");
});

test("generateCss composes controls, zaps, rules, then custom CSS", () => {
  const boost = defaultBoost({
    id: "test-boost",
    name: "Test",
    matches: ["*://*.example.com/*"],
    tint: "#f7f1e3",
    font: "georgia",
    scale: 110,
    textCase: "uppercase",
    invert: true,
    hue: 30,
    zaps: [
      {
        selector: "aside > div:nth-of-type(2)",
        relatedSelector: "aside > div.ad",
        useRelated: true,
        relatedCount: 4,
        label: "div.ad",
      },
    ],
    rules: [
      {
        selector: "article",
        candidates: ["article"],
        declarations: ["max-width: 720px !important;"],
        label: "article",
      },
    ],
    css: "h1 { letter-spacing: 0.02em; }",
  });
  const css = generateCss(boost);
  assert.match(css, /--boost-tint: #f7f1e3/);
  assert.match(css, /background-color: #f7f1e3 !important/);
  assert.match(css, /color: #14181d !important/);
  assert.match(css, /filter: invert\(1\) hue-rotate\(180deg\) hue-rotate\(30deg\) !important/);
  assert.match(css, /img, video, canvas/);
  assert.match(css, /font-family: Georgia/);
  assert.match(css, /zoom: 1\.1 !important/);
  assert.match(css, /text-transform: uppercase !important/);
  assert.match(css, /aside > div\.ad \{\n  display: none !important;\n\}/);
  assert.match(css, /article \{\n  max-width: 720px !important;\n\}/);
  assert.ok(css.indexOf("h1 { letter-spacing") > css.indexOf("article {"));
});

test("generateCss returns empty for an untouched boost", () => {
  const boost = defaultBoost({ id: "plain", name: "Plain", matches: ["*://*.example.com/*"] });
  assert.equal(generateCss(boost), "");
  assert.equal(generateJs(boost), "");
});

test("generateJs wraps user code with the boost bridge helper", () => {
  const boost = defaultBoost({
    id: "js-boost",
    name: "JS",
    matches: ["*://*.example.com/*"],
    js: "boost.send('hi', { ok: true });",
  });
  const code = generateJs(boost);
  assert.match(code, /ardiaPluginBridge/);
  assert.match(code, /boost\.send\('hi'/);
  assert.match(code, /catch \(error\)/);
});

test("generateCss defines Arc palette aliases for migrated Arc CSS", () => {
  const migrated = defaultBoost({
    id: "monarch",
    name: "Monarch",
    matches: ["*://*.monarch.com/*"],
    css: "body { background-color: var(--arc-palette-foregroundTertiary) !important; }",
  });
  const css = generateCss(migrated);
  assert.match(css, /--arc-palette-foregroundTertiary: color-mix\(in srgb, #14181d 30%, #ffffff\)/);
  assert.match(css, /--arc-palette-background: #ffffff/);
  assert.match(css, /--arc-background-simple-color: #ffffff/);
  assert.ok(css.indexOf("--arc-palette-background") < css.indexOf("background-color: var(--arc-palette"));

  const tinted = generateCss({ ...migrated, tint: "#f7f1e3", css: "" });
  assert.match(tinted, /--arc-palette-background: #f7f1e3/);

  const plain = defaultBoost({ id: "p", name: "P", matches: ["*://*.example.com/*"], css: "h1 { color: red; }" });
  assert.equal(generateCss(plain).includes("--arc-palette"), false);
});

test("themeSpecFor only tints chrome when enabled with a tint", () => {
  const base = defaultBoost({ id: "t", name: "T", matches: ["*://*.example.com/*"], tint: "#e6eefc" });
  assert.equal(themeSpecFor(base), null);
  const spec = themeSpecFor({ ...base, tintChrome: true });
  assert.deepEqual((spec as { tokens: unknown }).tokens, { accent: "#e6eefc" });
  assert.equal(themeSpecFor({ ...base, tintChrome: true, enabled: false }), null);
});

test("boostsForUrl prefers enabled boosts", () => {
  const off = defaultBoost({ id: "off", name: "Off", matches: ["*://*.example.com/*"], enabled: false });
  const on = defaultBoost({ id: "on", name: "On", matches: ["*://*.example.com/*"], enabled: true });
  const result = boostsForUrl([off, on], "https://www.example.com/page");
  assert.equal(result[0].id, "on");
});

test("scheme-less tab URLs still match and resolve hosts", () => {
  assert.equal(hostOf("app.monarch.com/accounts"), "app.monarch.com");
  assert.equal(hostOf("https://app.monarch.com/accounts"), "app.monarch.com");
  assert.equal(hostOf("about:blank"), "");
  assert.equal(isWebUrl("app.monarch.com/accounts"), true);
  assert.equal(isWebUrl("ardia://settings"), false);
  assert.equal(matchPattern("*://*.monarch.com/*", "app.monarch.com/accounts"), true);
  assert.equal(matchPattern("*://*.monarch.com/*", "https://app.monarch.com/accounts"), true);
  assert.equal(matchPattern("*://*.monarch.com/*", "youtube.com/watch"), false);
});

test("sanitizeBoost clamps values and drops invalid entries", () => {
  const boost = sanitizeBoost(
    {
      name: "Messy",
      matches: ["*://*.example.com/*", "not a pattern", "*://*.example.com/*"],
      tint: "red",
      hue: 999,
      scale: 500,
      zaps: [{ selector: "body" }, { selector: ".ad", label: "ad" }],
      rules: [{ selector: "article", declarations: ["color: red;", "bogus"] }],
    },
    "h1 {}",
    "",
    "messy-1",
  );
  assert.ok(boost);
  assert.deepEqual(boost.matches, ["*://*.example.com/*"]);
  assert.equal(boost.tint, null);
  assert.equal(boost.hue, 180);
  assert.equal(boost.scale, 150);
  assert.equal(boost.zaps.length, 1);
  assert.deepEqual(boost.rules[0].declarations, ["color: red;"]);
  assert.equal(sanitizeBoost({ matches: [] }, "", "", "x"), null);
});

test("presets toggle inside styles.css", () => {
  const added = applyPreset("", "reading-width");
  assert.equal(hasPreset(added, "reading-width"), true);
  assert.equal(applyPreset(added, "reading-width"), added);
  const removed = removePreset(added, "reading-width");
  assert.equal(hasPreset(removed, "reading-width"), false);
});

test("shuffle picks a tint and font deterministically with injected rand", () => {
  const boost = defaultBoost({ id: "s", name: "S", matches: ["*://*.example.com/*"] });
  const shuffled = shuffleBoost(boost, () => 0);
  assert.equal(shuffled.tint, "#f7f1e3");
  assert.equal(shuffled.font, "helvetica");
});

test("luminance drives readable text color", () => {
  assert.ok(luminance("#ffffff") > luminance("#000000"));
  assert.equal(readableTextOn("#f7f1e3"), "#14181d");
  assert.equal(readableTextOn("#14181d"), "#f5f7fa");
});

test("parseDeclarationLines keeps plain declarations, drops junk", () => {
  const css = [
    "color: rgb(20, 24, 29);",
    "font-size: 14px",
    "not a declaration",
    "</style><script>alert(1)</script>",
    "background: url(javascript:alert(1));",
    "  margin-top: 8px;  ",
    "",
  ].join("\n");
  assert.deepEqual(parseDeclarationLines(css), ["color: rgb(20, 24, 29);", "font-size: 14px;", "margin-top: 8px;"]);
});

test("parseWebUrl parses without the URL global (QuickJS has none)", () => {
  assert.deepEqual(parseWebUrl("https://app.monarch.com/accounts?chartType=performance&timeframe=month"), {
    protocol: "https:",
    hostname: "app.monarch.com",
    pathname: "/accounts",
    search: "?chartType=performance&timeframe=month",
    port: "",
  });
  assert.equal(parseWebUrl("app.monarch.com/accounts")?.hostname, "app.monarch.com");
  assert.equal(parseWebUrl("http://localhost:3000/dev")?.port, "3000");
  assert.equal(parseWebUrl("ardia://newtab"), null);
  assert.equal(parseWebUrl("not a url"), null);
  assert.equal(matchPattern("*://*.monarch.com/*", "https://app.monarch.com/accounts?x=1"), true);
});

test("upsertDeclaration raises limit to 48 and keeps the newly added declaration", () => {
  assert.equal(LIMITS.MAX_DECLARATIONS, 48);
  const full = Array.from({ length: LIMITS.MAX_DECLARATIONS }, (_, i) => `--p-${i}: ${i}px;`);
  const next = upsertDeclaration(full, "color: rebeccapurple !important");
  assert.equal(next.length, LIMITS.MAX_DECLARATIONS);
  assert.equal(next[next.length - 1], "color: rebeccapurple !important;");
  assert.equal(next[0], "--p-1: 1px;");
});

test("generateCss avoids double-inverting picture and nested svg", () => {
  const boost = defaultBoost({
    id: "inv",
    name: "Inv",
    matches: ["*://*.example.com/*"],
    invert: true,
  });
  const css = generateCss(boost);
  assert.match(css, /img, video, canvas, svg:not\(svg svg\), iframe, embed, object/);
  assert.equal(css.includes("picture"), false);
});

test("generateCss emits Arc palette aliases when --arc- is used in rules", () => {
  const boost = defaultBoost({
    id: "arc-rule",
    name: "Arc Rule",
    matches: ["*://*.example.com/*"],
    rules: [
      {
        selector: ".card",
        candidates: [".card"],
        declarations: ["background: var(--arc-palette-backgroundSecondary);"],
        label: ".card",
      },
    ],
  });
  const css = generateCss(boost);
  assert.match(css, /--arc-palette-background: #ffffff/);
  assert.match(css, /--arc-palette-backgroundSecondary:/);
});

test("removePreset strips edited preset blocks and returns empty string when nothing remains", () => {
  const added = applyPreset("", "reading-width");
  const edited = added.replace("760px", "900px").replace("  max-width", "    max-width");
  assert.equal(removePreset(edited, "reading-width"), "");

  const withOther = `${edited}\nh1 { color: teal; }\n`;
  assert.equal(removePreset(withOther, "reading-width"), "h1 { color: teal; }\n");

  const twoPresets = applyPreset(edited, "clear-links");
  const onlyClear = removePreset(twoPresets, "reading-width");
  assert.equal(hasPreset(onlyClear, "reading-width"), false);
  assert.equal(hasPreset(onlyClear, "clear-links"), true);
});

test("picker exports TOPIC_PICK_APPLIED and never falls back to zap on timeout", () => {
  assert.equal(TOPIC_PICK_APPLIED, "boosts:pick-applied");
  assert.equal(PICKER_CODE.includes('start("zap")'), false);
  assert.match(PICKER_CODE, /boosts:pick-ready/);
});

// Enough of a page to run the picker string in: a small element tree, the
// plugin bridge, and the listeners the picker adds.
function fakePage(href = "https://example.com/a") {
  type Listener = (event: unknown) => void;
  const element = (tagName = "div"): any => {
    const el: any = {
      tagName: tagName.toUpperCase(),
      id: "",
      style: {} as Record<string, string>,
      textContent: "",
      classList: [] as string[],
      children: [] as any[],
      parentElement: null,
      clicks: [] as Listener[],
      isConnected: true,
      get firstElementChild() {
        return el.children[0] ?? null;
      },
      addEventListener: (_type: string, fn: Listener) => el.clicks.push(fn),
      appendChild(child: any) {
        child.parentElement = el;
        el.children.push(child);
      },
      remove() {
        const list = el.parentElement?.children;
        if (list) list.splice(list.indexOf(el), 1);
        el.parentElement = null;
      },
      contains: (other: any): boolean => other === el || el.children.some((child: any) => child.contains(other)),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: el.width ?? 10, height: 10 }),
    };
    return el;
  };
  const html = element("html");
  const body = element("body");
  const card = element("section");
  const row = element("div");
  const text = element("span");
  card.id = "card";
  row.id = "row";
  text.id = "text";
  card.width = 300;
  row.width = 200;
  text.width = 100;
  html.appendChild(body);
  body.appendChild(card);
  card.appendChild(row);
  row.appendChild(text);
  const listeners = new Map<string, Listener>();
  const handlers = new Map<string, Listener>();
  const sent: { topic: string; payload: any }[] = [];
  const page = {
    element,
    html,
    body,
    card,
    row,
    text,
    under: text as any,
    counts: {} as Record<string, number>,
    visibility: "visible",
    zoom: "1",
    frame: null as (() => void) | null,
    sent,
    listeners,
    location: { host: "example.com", href },
  };
  const document = {
    createElement: element,
    querySelector: () => element(),
    querySelectorAll: (selector: string) => {
      const count = page.counts[selector] ?? (selector.startsWith("#") ? 1 : 0);
      return Array.from({ length: count }, () => ({}));
    },
    documentElement: html,
    head: html,
    body,
    get visibilityState() {
      return page.visibility;
    },
    elementFromPoint: () => page.under,
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const window: any = {};
  const bridge = {
    on: (topic: string, fn: Listener) => handlers.set(topic, fn),
    send: (topic: string, payload: unknown) => sent.push({ topic, payload }),
  };
  const run = () =>
    new Function("window", "document", "globalThis", "location", "setTimeout", "setInterval", "clearInterval", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", PICKER_CODE)(
      window,
      document,
      { ardiaPluginBridge: bridge },
      page.location,
      () => 0,
      () => 0,
      () => {},
      () => ({ zoom: page.zoom }),
      (fn: () => void) => ((page.frame = fn), 1),
      () => (page.frame = null),
    );
  run();
  const deliver = (topic: string, payload: unknown) => handlers.get(topic)!(payload);
  const me = () => sent.find((entry) => entry.topic === "boosts:pick-ready")!.payload.id as string;
  const event = (extra: object = {}) => ({
    clientX: 1,
    clientY: 1,
    target: page.under,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {},
    ...extra,
  });
  const fire = (type: string, extra: object = {}) => {
    const value = event(extra);
    listeners.get(type)?.(value);
    return value;
  };
  // The picker's own box and bar are the last two children of <html>.
  const ui = () => {
    const bar = html.children.find((child: any) => child.children.length === 3);
    const box = html.children[html.children.indexOf(bar) - 1];
    const [label, undo, done] = bar.children;
    return { box, bar, label, undo, done };
  };
  const press = (button: any) => button.clicks[0](event());
  const start = (mode = "zap") => deliver("boosts:pick-start", { mode, to: me() });
  return { page, run, deliver, me, fire, ui, press, start, sent, listeners };
}

test("picker starts only when a message names this page, and can start again", () => {
  const { sent, deliver, me, fire, start, listeners } = fakePage();
  assert.equal(listeners.has("click"), false);
  assert.deepEqual(sent[0].payload, { host: "example.com", id: me(), href: "https://example.com/a", visible: true });
  deliver("boosts:pick-start", { mode: "zap" });
  deliver("boosts:pick-start", { mode: "zap", to: "another-tab" });
  assert.equal(listeners.has("click"), false);
  start();
  assert.ok(listeners.has("click"));
  fire("keydown", { key: "Escape" });
  assert.equal(listeners.has("click"), false);
  assert.ok(sent.some((entry) => entry.topic === "boosts:pick-done"));
  deliver("boosts:pick-start", { mode: "zap", to: "another-tab" });
  assert.equal(listeners.has("click"), false);
  start();
  assert.ok(listeners.has("click"));
});

test("picker answers a probe and a zap check only on the visible page with that address", () => {
  const { page, sent, deliver, me } = fakePage("https://example.com/");
  const answers = (topic: string) => sent.filter((entry) => entry.topic === topic).map((entry) => entry.payload);
  page.counts[".ad"] = 3;
  const check = { request: "r1", url: "https://example.com/", selectors: [".ad", ".gone"] };
  deliver("boosts:pick-probe", { request: "p1", url: "https://example.com/other" });
  deliver("boosts:zap-check", { ...check, url: "https://example.com/other" });
  page.visibility = "hidden";
  deliver("boosts:pick-probe", { request: "p2", url: "https://example.com/" });
  deliver("boosts:zap-check", check);
  assert.deepEqual(answers("boosts:pick-alive"), []);
  assert.deepEqual(answers("boosts:zap-counts"), []);
  page.visibility = "visible";
  // Ardia may report the tab without a scheme.
  deliver("boosts:pick-probe", { request: "p3", url: "example.com" });
  deliver("boosts:zap-check", check);
  assert.deepEqual(answers("boosts:pick-alive"), [{ request: "p3", id: me() }]);
  assert.deepEqual(answers("boosts:zap-counts"), [{ request: "r1", counts: { ".ad": 3, ".gone": 0 } }]);
});

test("a second copy of the picker on a page does nothing", () => {
  const { run, sent } = fakePage();
  const before = sent.length;
  run();
  assert.equal(sent.length, before);
});

test("arrow keys widen and narrow the selection, and the click uses it", () => {
  const { page, sent, fire, start, ui } = fakePage();
  start();
  fire("mousemove");
  const width = () => ui().box.style.width;
  assert.equal(width(), "100px");
  assert.equal(fire("keydown", { key: "ArrowUp" }).prevented, true);
  assert.equal(width(), "200px");
  fire("keydown", { key: "ArrowUp" });
  assert.equal(width(), "300px");
  // body and html are never selected.
  fire("keydown", { key: "ArrowUp" });
  assert.equal(width(), "300px");
  // A small move over the same element keeps the wider selection.
  fire("mousemove", { clientX: 2 });
  assert.equal(width(), "300px");
  assert.equal(fire("keydown", { key: "ArrowDown" }).prevented, true);
  assert.equal(width(), "200px");
  fire("click");
  assert.equal(sent.at(-1)!.payload.selector, "#row");
  assert.match(ui().label.textContent, /Hiding/);

  // Onto another element: back to the innermost one, and down goes to a child.
  page.under = page.row;
  fire("mousemove");
  assert.equal(width(), "200px");
  fire("keydown", { key: "ArrowDown" });
  assert.equal(width(), "100px");
  page.under = page.card;
  fire("mousemove");
  assert.equal(width(), "300px");
  assert.match(ui().label.textContent, /bigger|Hiding/);
});

test("right-click widens like the up arrow and opens no menu", () => {
  const { fire, start, ui } = fakePage();
  start();
  fire("mousemove");
  assert.equal(fire("contextmenu").prevented, true);
  assert.equal(ui().box.style.width, "200px");
  fire("contextmenu");
  assert.equal(ui().box.style.width, "300px");
});

test("the highlight ignores the page's zoom and follows a moving element", () => {
  const { page, fire, start, ui } = fakePage();
  page.zoom = "0.5";
  start();
  assert.equal(ui().box.style.zoom, "2");
  assert.equal(ui().bar.style.zoom, "2");
  fire("mousemove");
  page.text.width = 140;
  page.zoom = "0.8";
  page.frame!();
  assert.equal(ui().box.style.width, "140px");
  assert.equal(ui().box.style.zoom, "1.25");
  page.text.isConnected = false;
  page.frame!();
  assert.equal(ui().box.style.display, "none");
  fire("keydown", { key: "Escape" });
  assert.equal(page.frame, null);
});

test("the Undo button appears after a zap and restores the element", () => {
  const { sent, deliver, fire, start, ui, press, listeners } = fakePage();
  start();
  assert.equal(ui().undo.style.display, "none");
  fire("mousemove");
  fire("click");
  deliver("boosts:pick-applied", { mode: "zap", selectors: ["#text"], added: 1 });
  assert.equal(ui().undo.style.display, "");
  assert.match(ui().label.textContent, /^Hid span/);
  const before = sent.length;
  press(ui().undo);
  assert.deepEqual(sent.slice(before).map((entry) => entry.topic), ["boosts:unpick"]);
  deliver("boosts:pick-applied", { mode: "zap", selectors: [], added: 0, restored: "span" });
  assert.equal(ui().undo.style.display, "none");
  assert.match(ui().label.textContent, /^Restored span/);
  press(ui().done);
  assert.equal(listeners.has("click"), false);
  assert.equal(sent.at(-1)!.payload.zapped, 0);
});

test("generateCss layers only the !important declarations of a rule", () => {
  const boost = defaultBoost({
    id: "layered",
    name: "Layered",
    matches: ["*://*.example.com/*"],
    rules: [
      {
        selector: ".card",
        candidates: [".card"],
        declarations: ["color: red !important;", "margin: 0;", "padding: 0 ! important;"],
        label: ".card",
      },
    ],
    css: ".card { color: blue; }",
  });
  const css = generateCss(boost);
  assert.ok(css.includes("@layer ardia-boosts-rules {\n.card {\n  color: red !important;\n  padding: 0 ! important;\n}\n}"));
  assert.ok(css.includes("\n\n.card {\n  margin: 0;\n}"));
  assert.ok(css.endsWith("/* styles.css */\n.card { color: blue; }\n"));
  assert.ok(LAYER_CODE.includes("@layer ardia-boosts-zap, ardia-boosts-rules;"));
});
