// Boosts core logic: types, match patterns, CSS generation, validation.
// Pure functions only — no Ardia host imports — so this file is unit-testable
// with `node --test` and shared by the plugin runtime and the dock panel.

export type RunAt = "document_start" | "document_end" | "document_idle";
export type World = "ISOLATED" | "MAIN";
export type FontId =
  | "default"
  | "helvetica"
  | "avenir"
  | "futura"
  | "georgia"
  | "iowan"
  | "charter"
  | "menlo"
  | "comic";
export type TextCase = "none" | "lowercase" | "uppercase" | "capitalize";

export interface Zap {
  selector: string;
  relatedSelector: string | null;
  useRelated: boolean;
  relatedCount: number;
  label: string;
}

export interface Rule {
  selector: string;
  candidates: string[];
  declarations: string[];
  label: string;
}

export interface Boost {
  id: string;
  name: string;
  matches: string[];
  enabled: boolean;
  tint: string | null;
  autoText: boolean;
  tintChrome: boolean;
  invert: boolean;
  hue: number;
  brightness: number;
  contrast: number;
  saturation: number;
  font: FontId;
  scale: number;
  textCase: TextCase;
  zaps: Zap[];
  rules: Rule[];
  css: string;
  js: string;
  runAt: RunAt;
  world: World;
  createdAt: number;
  updatedAt: number;
}

export const LIMITS = {
  MAX_BOOSTS: 24,
  MAX_MATCHES: 8,
  MAX_ZAPS: 64,
  MAX_RULES: 32,
  MAX_DECLARATIONS: 48,
  MAX_CODE_CHARS: 60000,
  MAX_NAME_CHARS: 80,
} as const;

export const FONTS: { id: FontId; label: string; stack: string | null }[] = [
  { id: "default", label: "Site font", stack: null },
  { id: "helvetica", label: "Helvetica Neue", stack: `"Helvetica Neue", Helvetica, Arial, sans-serif` },
  { id: "avenir", label: "Avenir Next", stack: `"Avenir Next", Avenir, "Segoe UI", sans-serif` },
  { id: "futura", label: "Futura", stack: `Futura, "Trebuchet MS", sans-serif` },
  { id: "georgia", label: "Georgia", stack: `Georgia, "Times New Roman", serif` },
  { id: "iowan", label: "Iowan Old Style", stack: `"Iowan Old Style", "Palatino Linotype", Palatino, serif` },
  { id: "charter", label: "Charter", stack: `Charter, "Bitstream Charter", Georgia, serif` },
  { id: "menlo", label: "Menlo", stack: `Menlo, Consolas, "Liberation Mono", monospace` },
  { id: "comic", label: "Comic Sans MS", stack: `"Comic Sans MS", "Comic Sans", cursive` },
];

export const TINTS: { label: string; color: string | null }[] = [
  { label: "None", color: null },
  { label: "Paper", color: "#f7f1e3" },
  { label: "Sepia", color: "#f3e5cf" },
  { label: "Mint", color: "#e3f2e7" },
  { label: "Sky", color: "#e6eefc" },
  { label: "Rose", color: "#fbe7ec" },
  { label: "Lavender", color: "#ece5fb" },
  { label: "Slate", color: "#e8ebee" },
  { label: "Ink", color: "#14181d" },
  { label: "Forest", color: "#14231b" },
  { label: "Navy", color: "#101a2e" },
];

export const CSS_PRESETS: { id: string; label: string; css: string }[] = [
  {
    id: "reading-width",
    label: "Reading width",
    css: `/* preset:reading-width */\nmain, article, [role="main"] {\n  max-width: 760px !important;\n  margin-left: auto !important;\n  margin-right: auto !important;\n}`,
  },
  {
    id: "unstick-headers",
    label: "Unstick headers",
    css: `/* preset:unstick-headers */\nheader, [class*="sticky" i] {\n  position: static !important;\n}`,
  },
  {
    id: "calm-motion",
    label: "Calm motion",
    css: `/* preset:calm-motion */\n*, *::before, *::after {\n  animation-duration: 0.01ms !important;\n  animation-iteration-count: 1 !important;\n  transition-duration: 0.01ms !important;\n  scroll-behavior: auto !important;\n}`,
  },
  {
    id: "clear-links",
    label: "Clear links",
    css: `/* preset:clear-links */\na {\n  text-decoration: underline !important;\n  text-underline-offset: 2px;\n}`,
  },
  {
    id: "strong-focus",
    label: "Strong focus ring",
    css: `/* preset:strong-focus */\n:focus-visible {\n  outline: 3px solid currentColor !important;\n  outline-offset: 2px !important;\n}`,
  },
];

// ---------- match patterns ----------

export type PatternCheck = { ok: true } | { ok: false; error: string };

const LABEL_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;

function validHost(host: string): boolean {
  if (host === "*") return true;
  const bare = host.startsWith("*.") ? host.slice(2) : host;
  if (!bare || bare.includes("*")) return false;
  return bare.split(".").every((label) => LABEL_RE.test(label));
}

// Mirrors Ardia's match-pattern rules: scheme http/https/*, host * / *.domain /
// domain with optional port, and a path starting with "/".
export function validatePattern(pattern: string): PatternCheck {
  const value = pattern.trim();
  if (!value) return { ok: false, error: "Pattern is empty." };
  if (value === "<all_urls>") return { ok: false, error: "Use *://*/* instead of <all_urls>." };
  if (/[\s"]/.test(value)) return { ok: false, error: "Patterns cannot contain spaces or quotes." };
  const match = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(value);
  if (!match) return { ok: false, error: "Use the form https://*.example.com/* — a path is required." };
  const hostPort = match[2];
  const colon = hostPort.lastIndexOf(":");
  let host = hostPort;
  if (colon >= 0) {
    host = hostPort.slice(0, colon);
    const port = hostPort.slice(colon + 1);
    if (port !== "*") {
      const num = Number(port);
      if (!/^\d+$/.test(port) || num > 65535) return { ok: false, error: "Port must be 0–65535 or *." };
    }
  }
  if (!validHost(host)) return { ok: false, error: "Host must be *, *.example.com, or example.com." };
  return { ok: true };
}

export function matchPattern(pattern: string, url: string): boolean {
  if (!validatePattern(pattern).ok) return false;
  const parsed = parseWebUrl(url);
  if (!parsed) return false;
  const match = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern.trim());
  if (!match) return false;
  const scheme = match[1];
  if (scheme !== "*" && `${scheme}:` !== parsed.protocol) return false;
  const hostPort = match[2];
  const colon = hostPort.lastIndexOf(":");
  const host = colon >= 0 ? hostPort.slice(0, colon) : hostPort;
  const port = colon >= 0 ? hostPort.slice(colon + 1) : null;
  const hostname = parsed.hostname.toLowerCase();
  if (host !== "*") {
    const wanted = host.toLowerCase();
    if (wanted.startsWith("*.")) {
      const base = wanted.slice(2);
      if (hostname !== base && !hostname.endsWith(`.${base}`)) return false;
    } else if (hostname !== wanted) {
      return false;
    }
  }
  if (port && port !== "*") {
    const effective = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (effective !== port) return false;
  }
  const pathGlob = match[3];
  const pathRegex = new RegExp(
    `^${pathGlob.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`,
  );
  return pathRegex.test(parsed.pathname + parsed.search);
}

// Ardia tab URLs are not guaranteed to carry a scheme, so URL parsing
// normalizes scheme-less host/path strings before giving up.
export interface ParsedWebUrl {
  protocol: string;
  hostname: string;
  pathname: string;
  search: string;
  port: string;
}

// Ardia plugins run in a QuickJS VM with no URL global, so web URLs are
// parsed by hand. Accepts full http(s) URLs and scheme-less host forms
// ("app.example.com/accounts") that Ardia sometimes reports for tabs.
export function parseWebUrl(url: string): ParsedWebUrl | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  const match = /^(?:(https?):\/\/)?(?:[^@/]+@)?([a-z0-9.-]+)(?::(\d+))?(\/[^?#]*)?(\?[^#]*)?(?:#.*)?$/i.exec(trimmed);
  if (!match) return null;
  const hostname = match[2].toLowerCase();
  if (hostname !== "localhost" && !hostname.includes(".")) return null;
  return {
    protocol: `${(match[1] ?? "https").toLowerCase()}:`,
    hostname,
    pathname: match[4] ?? "/",
    search: match[5] ?? "",
    port: match[3] ?? "",
  };
}

export function hostOf(url: string): string {
  return parseWebUrl(url)?.hostname.toLowerCase() ?? "";
}

export function isWebUrl(url: string): boolean {
  return parseWebUrl(url) !== null;
}

export function patternForHost(host: string, subdomains = true): string {
  const clean = host.toLowerCase();
  if (!subdomains) return `*://${clean}/*`;
  const base = clean.startsWith("www.") ? clean.slice(4) : clean;
  return `*://*.${base}/*`;
}

export function patternHost(pattern: string): string {
  const match = /^(?:\*|https?):\/\/([^/:]+)/.exec(pattern.trim());
  return match ? match[1].toLowerCase() : "";
}

export function isSubdomainPattern(pattern: string): boolean {
  return patternHost(pattern).startsWith("*.");
}

export function withSubdomains(pattern: string, subdomains: boolean): string {
  const host = patternHost(pattern);
  if (!host || host === "*") return pattern;
  const base = host.replace(/^\*\./, "");
  return patternForHost(base, subdomains);
}

// ---------- ids ----------

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "boost";
}

export function makeBoostId(name: string, taken: ReadonlySet<string>, suffix: string): string {
  const base = slugify(name);
  const cleanSuffix = suffix.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6) || "x";
  let id = `${base}-${cleanSuffix}`;
  let counter = 2;
  while (taken.has(id)) {
    id = `${base}-${cleanSuffix}-${counter}`;
    counter += 1;
  }
  return id.slice(0, 64);
}

// ---------- selectors & declarations ----------

export function validSelector(selector: string): boolean {
  const value = selector.trim();
  if (!value || value.length > 512) return false;
  if (/[{};\n\r]/.test(value)) return false;
  if (/^(html|body|\*)$/i.test(value)) return false;
  return true;
}

export function validDeclaration(declaration: string): boolean {
  const value = declaration.trim();
  if (!value || value.length > 300) return false;
  if (/[{};\n\r]/.test(value.replace(/;$/, ""))) return false;
  return /^[a-z-]+\s*:/i.test(value) || /^--[a-z0-9-]+\s*:/i.test(value);
}

// Parse a block of CSS declaration lines (e.g. computed styles captured
// by the picker's copy mode) into rule declarations. Anything that is
// not a plain `prop: value` line is dropped.
export function parseDeclarationLines(css: string): string[] {
  const lines: string[] = [];
  for (const raw of css.split("\n")) {
    const line = raw.trim().replace(/;$/, "").trim();
    if (!line || /[<>]/.test(line) || /javascript:|expression\(/i.test(line)) continue;
    const declaration = `${line};`;
    if (!validDeclaration(declaration)) continue;
    lines.push(declaration);
    if (lines.length >= 60) break;
  }
  return lines;
}

export function normalizeDeclaration(declaration: string): string {
  const value = declaration.trim().replace(/;+$/, "");
  return `${value};`;
}

export function declarationProperty(declaration: string): string {
  const colon = declaration.indexOf(":");
  return colon >= 0 ? declaration.slice(0, colon).trim().toLowerCase() : "";
}

export function upsertDeclaration(list: string[], declaration: string): string[] {
  if (!validDeclaration(declaration)) return list;
  const normalized = normalizeDeclaration(declaration);
  const property = declarationProperty(normalized);
  const next = list.filter((entry) => declarationProperty(entry) !== property);
  next.push(normalized);
  return next.length > LIMITS.MAX_DECLARATIONS ? next.slice(next.length - LIMITS.MAX_DECLARATIONS) : next;
}

export function fontSizeDeclaration(list: string[], deltaPercent: number): string {
  const current = list.find((entry) => declarationProperty(entry) === "font-size");
  let percent = 100;
  if (current) {
    const found = /(\d+(?:\.\d+)?)%/.exec(current);
    if (found) percent = Number(found[1]);
  }
  const next = Math.min(250, Math.max(50, Math.round(percent + deltaPercent)));
  return `font-size: ${next}% !important;`;
}

// ---------- color helpers ----------

export function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return 1;
  const value = match[1];
  const channel = (start: number) => {
    const raw = parseInt(value.slice(start, start + 2), 16) / 255;
    return raw <= 0.03928 ? raw / 12.92 : Math.pow((raw + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

export function readableTextOn(hex: string): string {
  return luminance(hex) > 0.35 ? "#14181d" : "#f5f7fa";
}

function validHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

// ---------- CSS / JS generation ----------

export function generateCss(boost: Boost): string {
  const parts: string[] = [];

  if (boost.tint) {
    parts.push(`:root {\n  --boost-tint: ${boost.tint};\n  --boost-accent: ${boost.tint};\n}`);
    parts.push(`html, body {\n  background-color: ${boost.tint} !important;\n}`);
    if (boost.autoText) {
      parts.push(`body {\n  color: ${readableTextOn(boost.tint)} !important;\n}`);
    }
  }

  // Arc palette compatibility: Arc exposed its theme colors to pages as
  // --arc-palette-* variables, and migrated Arc Boost CSS references them.
  // Define aliases derived from the boost tint (neutral defaults without
  // one) so that CSS resolves instead of silently doing nothing.
  const usesArcVar =
    /--arc-/.test(boost.css) ||
    boost.rules.some((rule) => rule.declarations.some((decl) => /--arc-/.test(decl)));
  if (boost.tint || usesArcVar) {
    const arcBase = boost.tint ?? "#ffffff";
    const arcText = readableTextOn(arcBase);
    parts.push(
      [
        `/* Arc palette compatibility (derived from the boost tint) */`,
        `:root {`,
        `  --arc-palette-background: ${arcBase};`,
        `  --arc-background-simple-color: ${arcBase};`,
        `  --arc-palette-backgroundSecondary: color-mix(in srgb, ${arcBase} 94%, ${arcText} 6%);`,
        `  --arc-palette-backgroundTertiary: color-mix(in srgb, ${arcBase} 88%, ${arcText} 12%);`,
        `  --arc-palette-foregroundPrimary: ${arcText};`,
        `  --arc-palette-foregroundSecondary: color-mix(in srgb, ${arcText} 62%, ${arcBase});`,
        `  --arc-palette-foregroundTertiary: color-mix(in srgb, ${arcText} 30%, ${arcBase});`,
        `  --arc-palette-minContrastColor: color-mix(in srgb, ${arcText} 10%, ${arcBase});`,
        `  --arc-palette-maxContrastColor: ${arcText};`,
        `  --arc-palette-focus: ${boost.tint ?? "#2f6fed"};`,
        `  --arc-palette-title: ${arcText};`,
        `  --arc-palette-subtitle: color-mix(in srgb, ${arcText} 62%, ${arcBase});`,
        `  --arc-palette-hover: color-mix(in srgb, ${arcBase} 94%, ${arcText} 6%);`,
        `}`,
      ].join("\n"),
    );
  }

  const chain: string[] = [];
  if (boost.invert) chain.push("invert(1)", "hue-rotate(180deg)");
  if (boost.hue !== 0) chain.push(`hue-rotate(${boost.hue}deg)`);
  if (boost.brightness !== 100) chain.push(`brightness(${boost.brightness}%)`);
  if (boost.contrast !== 100) chain.push(`contrast(${boost.contrast}%)`);
  if (boost.saturation !== 100) chain.push(`saturate(${boost.saturation}%)`);
  if (chain.length > 0) {
    parts.push(`html {\n  filter: ${chain.join(" ")} !important;\n}`);
    const counter: string[] = [];
    if (boost.invert) counter.push("invert(1)", "hue-rotate(180deg)");
    if (boost.hue !== 0) counter.push(`hue-rotate(${-boost.hue}deg)`);
    if (counter.length > 0) {
      parts.push(
        `img, video, canvas, svg:not(svg svg), iframe, embed, object {\n  filter: ${counter.join(" ")} !important;\n}`,
      );
    }
  }

  const font = FONTS.find((entry) => entry.id === boost.font);
  if (font && font.stack) {
    parts.push(
      `body, body *:not(pre):not(code):not(kbd):not(samp):not(svg):not([class*="icon" i]):not([class*="fa-" i]) {\n  font-family: ${font.stack} !important;\n}`,
    );
  }

  if (boost.scale !== 100) {
    parts.push(`html {\n  zoom: ${boost.scale / 100} !important;\n}`);
  }

  if (boost.textCase !== "none") {
    parts.push(`body, body * {\n  text-transform: ${boost.textCase} !important;\n}`);
  }

  for (const zap of boost.zaps) {
    const selector = zap.useRelated && zap.relatedSelector ? zap.relatedSelector : zap.selector;
    if (validSelector(selector)) {
      parts.push(`${selector} {\n  display: none !important;\n}`);
    }
  }

  for (const rule of boost.rules) {
    if (!validSelector(rule.selector) || rule.declarations.length === 0) continue;
    const declarations = rule.declarations.filter(validDeclaration).map(normalizeDeclaration);
    if (declarations.length === 0) continue;
    parts.push(`${rule.selector} {\n${declarations.map((entry) => `  ${entry}`).join("\n")}\n}`);
  }

  const custom = boost.css.trim();
  if (custom) parts.push(`/* styles.css */\n${custom}`);

  if (parts.length === 0) return "";
  return `/* Boosts · ${boost.name} · generated controls first, styles.css last */\n\n${parts.join("\n\n")}\n`;
}

export function generateJs(boost: Boost): string {
  const code = boost.js.trim();
  if (!code) return "";
  const label = JSON.stringify(boost.name);
  return [
    `// Boosts · ${boost.name} · script.js`,
    `(async () => {`,
    `  const boost = {`,
    `    host: location.host,`,
    `    send(topic, payload) { try { globalThis.ardiaPluginBridge?.send(topic, payload); } catch {} },`,
    `    on(topic, handler) { try { globalThis.ardiaPluginBridge?.on(topic, handler); } catch {} },`,
    `  };`,
    `  try {`,
    code,
    `  } catch (error) {`,
    `    console.error("[Boosts]", ${label}, error);`,
    `  }`,
    `})();`,
    ``,
  ].join("\n");
}

export function themeSpecFor(boost: Boost): Record<string, unknown> | null {
  if (!boost.enabled || !boost.tintChrome || !boost.tint) return null;
  return {
    mode: "any",
    tokens: { accent: boost.tint },
    glass: { intensity: 0.5, tint: `${boost.tint}2e` },
    backdrop: { tint: `${boost.tint}1f`, grain: 0.06 },
  };
}

export function boostHosts(boost: Boost): string[] {
  const hosts: string[] = [];
  for (const pattern of boost.matches) {
    const host = patternHost(pattern);
    if (host && host !== "*" && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

export function boostsForUrl(boosts: Boost[], url: string): Boost[] {
  const matching = boosts.filter((boost) => boost.matches.some((pattern) => matchPattern(pattern, url)));
  return [...matching.filter((boost) => boost.enabled), ...matching.filter((boost) => !boost.enabled)];
}

export function primaryBoostForUrl(boosts: Boost[], url: string): Boost | null {
  return boostsForUrl(boosts, url)[0] ?? null;
}

// ---------- presets in styles.css ----------

export function presetMarker(presetId: string): string {
  return `/* preset:${presetId} */`;
}

export function hasPreset(css: string, presetId: string): boolean {
  return css.includes(presetMarker(presetId));
}

export function applyPreset(css: string, presetId: string): string {
  const preset = CSS_PRESETS.find((entry) => entry.id === presetId);
  if (!preset || hasPreset(css, presetId)) return css;
  const trimmed = css.trim();
  return trimmed ? `${trimmed}\n\n${preset.css}\n` : `${preset.css}\n`;
}

export function removePreset(css: string, presetId: string): string {
  const preset = CSS_PRESETS.find((entry) => entry.id === presetId);
  if (!preset) return css;
  let next: string;
  if (css.includes(preset.css)) {
    next = css.replace(preset.css, "");
  } else {
    const marker = presetMarker(presetId);
    const start = css.indexOf(marker);
    if (start < 0) return css;
    const afterMarker = start + marker.length;
    const nextPreset = css.indexOf("/* preset:", afterMarker);
    const nextBlank = css.indexOf("\n\n", afterMarker);
    let end = css.length;
    if (nextPreset >= 0 && nextBlank >= 0) end = Math.min(nextPreset, nextBlank);
    else if (nextPreset >= 0) end = nextPreset;
    else if (nextBlank >= 0) end = nextBlank;
    next = css.slice(0, start) + css.slice(end);
  }
  const cleaned = next.replace(/\n{3,}/g, "\n\n").trim();
  return cleaned ? `${cleaned}\n` : "";
}

// ---------- shuffle (Arc's dice) ----------

export function shuffleBoost(boost: Boost, rand: () => number): Boost {
  const tints = TINTS.filter((entry) => entry.color !== null);
  const fonts = FONTS.filter((entry) => entry.id !== "default");
  const tint = tints[Math.floor(rand() * tints.length)]?.color ?? boost.tint;
  const font = fonts[Math.floor(rand() * fonts.length)]?.id ?? boost.font;
  return { ...boost, tint, font, autoText: true };
}

// ---------- defaults, sanitizing, serialization ----------

export function defaultBoost(partial: Partial<Boost> & { id: string; name: string; matches: string[] }): Boost {
  const now = Date.now();
  return {
    enabled: true,
    tint: null,
    autoText: true,
    tintChrome: false,
    invert: false,
    hue: 0,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    font: "default",
    scale: 100,
    textCase: "none",
    zaps: [],
    rules: [],
    css: "",
    js: "",
    runAt: "document_idle",
    world: "ISOLATED",
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, num));
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function sanitizeZap(raw: unknown): Zap | null {
  if (!raw || typeof raw !== "object") return null;
  const zap = raw as Record<string, unknown>;
  const selector = asString(zap.selector).trim();
  if (!validSelector(selector)) return null;
  const related = asString(zap.relatedSelector).trim();
  return {
    selector,
    relatedSelector: related && validSelector(related) ? related : null,
    useRelated: zap.useRelated === true,
    relatedCount: clampInt(zap.relatedCount, 0, 10000, 0),
    label: asString(zap.label, selector).slice(0, 120),
  };
}

function sanitizeRule(raw: unknown): Rule | null {
  if (!raw || typeof raw !== "object") return null;
  const rule = raw as Record<string, unknown>;
  const selector = asString(rule.selector).trim();
  if (!validSelector(selector)) return null;
  const candidates = Array.isArray(rule.candidates)
    ? rule.candidates.filter((entry): entry is string => typeof entry === "string" && validSelector(entry)).slice(0, 6)
    : [];
  const declarations = Array.isArray(rule.declarations)
    ? rule.declarations
        .filter((entry): entry is string => typeof entry === "string" && validDeclaration(entry))
        .map(normalizeDeclaration)
        .slice(0, LIMITS.MAX_DECLARATIONS)
    : [];
  return {
    selector,
    candidates: candidates.length > 0 ? candidates : [selector],
    declarations,
    label: asString(rule.label, selector).slice(0, 120),
  };
}

export function sanitizeBoost(raw: unknown, css: string, js: string, fallbackId: string): Boost | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const matches = Array.isArray(data.matches)
    ? [...new Set(data.matches.filter((entry): entry is string => typeof entry === "string" && validatePattern(entry).ok))]
        .slice(0, LIMITS.MAX_MATCHES)
    : [];
  if (matches.length === 0) return null;
  const font = FONTS.some((entry) => entry.id === data.font) ? (data.font as FontId) : "default";
  const textCase = ["none", "lowercase", "uppercase", "capitalize"].includes(asString(data.textCase))
    ? (data.textCase as TextCase)
    : "none";
  const runAt = ["document_start", "document_end", "document_idle"].includes(asString(data.runAt))
    ? (data.runAt as RunAt)
    : "document_idle";
  const zaps = Array.isArray(data.zaps)
    ? data.zaps.map(sanitizeZap).filter((zap): zap is Zap => zap !== null).slice(0, LIMITS.MAX_ZAPS)
    : [];
  const rules = Array.isArray(data.rules)
    ? data.rules.map(sanitizeRule).filter((rule): rule is Rule => rule !== null).slice(0, LIMITS.MAX_RULES)
    : [];
  return {
    id: fallbackId,
    name: asString(data.name, fallbackId).trim().slice(0, LIMITS.MAX_NAME_CHARS) || fallbackId,
    matches,
    enabled: data.enabled !== false,
    tint: validHex(data.tint) ? data.tint.toLowerCase() : null,
    autoText: data.autoText !== false,
    tintChrome: data.tintChrome === true,
    invert: data.invert === true,
    hue: clampInt(data.hue, -180, 180, 0),
    brightness: clampInt(data.brightness, 50, 150, 100),
    contrast: clampInt(data.contrast, 50, 150, 100),
    saturation: clampInt(data.saturation, 0, 200, 100),
    font,
    scale: clampInt(data.scale, 90, 150, 100),
    textCase,
    zaps,
    rules,
    css: css.slice(0, LIMITS.MAX_CODE_CHARS),
    js: js.slice(0, LIMITS.MAX_CODE_CHARS),
    runAt,
    world: data.world === "MAIN" ? "MAIN" : "ISOLATED",
    createdAt: clampInt(data.createdAt, 0, Number.MAX_SAFE_INTEGER, Date.now()),
    updatedAt: clampInt(data.updatedAt, 0, Number.MAX_SAFE_INTEGER, Date.now()),
  };
}

export function serializeBoostJson(boost: Boost): string {
  const { css: _css, js: _js, ...rest } = boost;
  return `${JSON.stringify({ version: 1, ...rest }, null, 2)}\n`;
}

export function resetBoostEdits(boost: Boost): Boost {
  return {
    ...boost,
    tint: null,
    autoText: true,
    tintChrome: false,
    invert: false,
    hue: 0,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    font: "default",
    scale: 100,
    textCase: "none",
    zaps: [],
    rules: [],
  };
}

export function exampleBoosts(now: number): Boost[] {
  const wikipedia = defaultBoost({
    id: "example-wikipedia-reading",
    name: "Reading · Wikipedia",
    matches: ["*://*.wikipedia.org/*"],
    enabled: false,
    tint: "#f7f1e3",
    font: "charter",
    scale: 110,
    css: `/* Example Boost (disabled). Enable it, then edit freely.\n   styles.css is appended after the generated controls. */\n#centralNotice, .vector-header {\n  display: none !important;\n}\n`,
    createdAt: now,
    updatedAt: now,
  });
  const youtube = defaultBoost({
    id: "example-youtube-focus",
    name: "Focus · YouTube",
    matches: ["*://*.youtube.com/*"],
    enabled: false,
    css: `/* Example Boost (disabled). Hides recommendations and comments. */\n#secondary, ytd-comments {\n  display: none !important;\n}\n`,
    createdAt: now,
    updatedAt: now,
  });
  return [wikipedia, youtube];
}

// ---------- Arc import ----------

export function convertArcPattern(pattern: string): string | null {
  const value = pattern.trim();
  if (value === "<all_urls>") return "*://*/*";
  if (validatePattern(value).ok) return value;
  const withPath = `${value.replace(/\/$/, "")}/*`;
  return validatePattern(withPath).ok ? withPath : null;
}

export function arcImportBoost(
  manifest: unknown,
  files: Record<string, string>,
  taken: ReadonlySet<string>,
  suffix: string,
  now: number,
): Boost | null {
  if (!manifest || typeof manifest !== "object") return null;
  const data = manifest as Record<string, unknown>;
  const scripts = Array.isArray(data.content_scripts) ? data.content_scripts : [];
  const matches: string[] = [];
  const cssParts: string[] = [];
  const jsParts: string[] = [];
  for (const entry of scripts) {
    if (!entry || typeof entry !== "object") continue;
    const script = entry as Record<string, unknown>;
    if (Array.isArray(script.matches)) {
      for (const pattern of script.matches) {
        if (typeof pattern !== "string") continue;
        const converted = convertArcPattern(pattern);
        if (converted && !matches.includes(converted)) matches.push(converted);
      }
    }
    if (Array.isArray(script.css)) {
      for (const file of script.css) {
        if (typeof file === "string" && files[file]) cssParts.push(files[file]);
      }
    }
    if (Array.isArray(script.js)) {
      for (const file of script.js) {
        if (typeof file === "string" && files[file]) jsParts.push(files[file]);
      }
    }
  }
  if (matches.length === 0) return null;
  const name = asString(data.name, "Imported Boost").trim().slice(0, LIMITS.MAX_NAME_CHARS) || "Imported Boost";
  return defaultBoost({
    id: makeBoostId(name, taken, suffix),
    name,
    matches: matches.slice(0, LIMITS.MAX_MATCHES),
    enabled: true,
    css: cssParts.join("\n\n").slice(0, LIMITS.MAX_CODE_CHARS),
    js: jsParts.join("\n\n").slice(0, LIMITS.MAX_CODE_CHARS),
    createdAt: now,
    updatedAt: now,
  });
}
