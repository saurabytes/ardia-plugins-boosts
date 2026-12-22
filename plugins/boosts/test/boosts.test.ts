import assert from "node:assert/strict";
import test from "node:test";
import {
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

test("picker ignores start messages once its own pick has ended", () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const sent: string[] = [];
  const element = () => ({ style: {}, addEventListener() {}, appendChild() {}, remove() {}, contains: () => false });
  const keys = new Map<string, (event: unknown) => void>();
  const page = {
    document: {
      createElement: element,
      querySelector: element,
      documentElement: element(),
      addEventListener: (type: string, fn: (event: unknown) => void) => keys.set(type, fn),
      removeEventListener: (type: string) => keys.delete(type),
    },
    bridge: { on: (topic: string, fn: (payload: unknown) => void) => listeners.set(topic, fn), send: (topic: string) => sent.push(topic) },
  };
  const run = new Function("window", "document", "globalThis", "location", "setTimeout", PICKER_CODE);
  run({}, page.document, { ardiaPluginBridge: page.bridge }, { host: "example.com" }, () => {});
  const start = listeners.get("boosts:pick-start")!;
  start({ mode: "zap" });
  assert.ok(keys.has("click"));
  keys.get("keydown")!({ key: "Escape", preventDefault() {} });
  assert.equal(keys.has("click"), false);
  assert.ok(sent.includes("boosts:pick-done"));
  start({ mode: "zap" });
  assert.equal(keys.has("click"), false);
});
