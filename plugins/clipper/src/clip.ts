// Clipper pure logic: slugs, YAML frontmatter, markdown assembly, filename
// dedupe, and capture sanitizing. No host imports — fully unit-testable.

export interface Capture {
  title: string;
  url: string;
  selection: string;
  mainText: string;
}

export type CaptureMode = "page" | "selection";

export interface ClipMeta {
  title: string;
  url: string;
  clipped: string;
  source: string;
}

export const LIMITS = {
  MAX_MAIN_TEXT: 20000,
  MAX_SELECTION: 20000,
  MAX_TITLE: 300,
  SLUG_MAX: 60,
  MAX_CLIPS_LIST: 50,
} as const;

// Ardia plugins run in a QuickJS VM with no URL global: parse by hand.
export function hostOf(url: string): string {
  const match = /^(?:https?:\/\/)?(?:[^@/]+@)?([a-z0-9.-]+)/i.exec(url.trim());
  if (!match) return "";
  const host = match[1].toLowerCase();
  return host === "localhost" || host.includes(".") ? host : "";
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

// Per-site match pattern for the capture script (subdomains included, so a
// reload on any subdomain of the same site still captures).
export function patternForHost(host: string): string {
  const clean = host.toLowerCase();
  const base = clean.startsWith("www.") ? clean.slice(4) : clean;
  return `*://*.${base}/*`;
}

// Ardia's QuickJS plugin VM has no URL global (the v0.1.6 lesson), so
// every non-core global is treated as suspect: String.prototype.normalize
// is core ES2015 and QuickJS ships it, but slugify must never throw on a
// runtime that lacks it — a clip save failing beats a slightly worse slug.
function stripDiacritics(text: string): string {
  try {
    return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  } catch {
    return text;
  }
}

export function slugify(title: string): string {
  const slug = stripDiacritics(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, LIMITS.SLUG_MAX)
    .replace(/-+$/g, "");
  return slug || "clip";
}

export function dateStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Quote a YAML scalar when plain form would be ambiguous. JSON string
// syntax is valid YAML double-quoted style, so it doubles as the escaper.
export function yamlScalar(value: string): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) return '""';
  if (/[:#\[\]{}&*!|>'"%@`,]/.test(clean) || /^[-?:,[\]{}#&*!|>'"%@`]/.test(clean) || /^(true|false|null|yes|no|on|off)$/i.test(clean) || /^-?\d/.test(clean)) {
    return JSON.stringify(clean);
  }
  return clean;
}

export function buildFrontmatter(meta: ClipMeta): string {
  return [
    "---",
    `title: ${yamlScalar(meta.title)}`,
    `url: ${yamlScalar(meta.url)}`,
    `clipped: ${meta.clipped}`,
    `source: ${yamlScalar(meta.source)}`,
    "---",
  ].join("\n");
}

// Read back the four frontmatter fields we write. Tolerant of hand edits:
// unknown keys are ignored, missing fields come back empty.
export function parseFrontmatter(text: string): Partial<ClipMeta> {
  const meta: Partial<ClipMeta> = {};
  if (!text.startsWith("---")) return meta;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return meta;
  for (const line of text.slice(3, end).split("\n")) {
    const match = /^(title|url|clipped|source):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        value = value.replace(/^"|"$/g, "");
      }
    }
    meta[match[1] as keyof ClipMeta] = value;
  }
  return meta;
}

// Turn raw page text into clean markdown paragraphs: split on blank lines
// (or single newlines when the source has no blank lines), collapse
// whitespace inside each paragraph, drop empties.
export function normalizeParagraphs(text: string): string {
  const unified = text.replace(/\r\n?/g, "\n");
  const blocks = unified.includes("\n\n") ? unified.split(/\n\s*\n/) : unified.split("\n");
  return blocks
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter((block) => block.length > 0)
    .join("\n\n");
}

export function buildMarkdown(capture: Capture, clippedAt: string): string {
  const title = capture.title.replace(/\s+/g, " ").trim() || "Untitled";
  const frontmatter = buildFrontmatter({
    title,
    url: capture.url,
    clipped: clippedAt,
    source: hostOf(capture.url),
  });
  const selection = normalizeParagraphs(capture.selection);
  const mainText = normalizeParagraphs(capture.mainText);
  const parts = [frontmatter, "", `# ${title}`, ""];
  if (selection) {
    parts.push("## Selection", "", selection, "");
    if (mainText) parts.push("## Page text", "", mainText, "");
  } else if (mainText) {
    parts.push(mainText, "");
  } else {
    parts.push("_No readable text was captured from this page._", "");
  }
  return parts.join("\n");
}

// YYYY-MM-DD-<slug>.md, deduped with -2, -3, … against existing names.
export function clipFilename(date: Date, title: string, existing: ReadonlySet<string>): string {
  const base = `${dateStamp(date)}-${slugify(title)}`;
  let candidate = `${base}.md`;
  let suffix = 2;
  while (existing.has(candidate)) {
    candidate = `${base}-${suffix}.md`;
    suffix += 1;
  }
  return candidate;
}

function capText(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

// Coerce an untrusted bridge payload into a bounded Capture.
export function sanitizeCapture(raw: unknown): Capture {
  const payload = (raw ?? {}) as Record<string, unknown>;
  return {
    title: capText(payload.title, LIMITS.MAX_TITLE).replace(/\s+/g, " ").trim(),
    url: capText(payload.url, 2048).trim(),
    selection: capText(payload.selection, LIMITS.MAX_SELECTION),
    mainText: capText(payload.mainText, LIMITS.MAX_MAIN_TEXT),
  };
}
