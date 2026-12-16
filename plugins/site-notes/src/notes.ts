// Site Notes pure logic: host normalization, parent-domain chains, YAML
// frontmatter round-trip, note sanitizing, quick-add bullets, sorting,
// search, and inherited-note resolution. No host imports — fully
// unit-testable (same pattern as Boosts/Clipper pure modules).

export interface SiteNote {
  host: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  body: string;
}

export interface NoteResolution {
  kind: "own" | "inherited" | "none";
  note: SiteNote | null;
  /** The normalized host the resolution was requested for. */
  forHost: string;
  /** The host whose note matched (== forHost for "own"), "" for "none". */
  matchedHost: string;
}

export const LIMITS = {
  MAX_BODY_CHARS: 60000,
  MAX_TITLE_CHARS: 200,
  MAX_QUICK_ADD_CHARS: 1000,
  MAX_HOST_CHARS: 253,
  MAX_NOTES: 500,
  MAX_PREVIEW_CHARS: 160,
} as const;

// Two-label public suffixes where the registrable domain has three labels.
// Not a full public-suffix list — just enough that inherited-note lookup
// stops at example.co.uk instead of walking up to co.uk.
const MULTI_LABEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk",
  "com.au", "net.au", "org.au", "edu.au",
  "co.nz", "com.br", "com.mx", "com.ar", "com.co",
  "co.jp", "co.kr", "co.in", "com.sg", "com.hk", "com.tw",
  "com.cn", "com.pl", "com.tr", "com.ua", "co.za", "co.il",
]);

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function isIpv4(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

// Normalize a URL or bare host into the canonical note key:
// lowercase, "www." stripped, trailing dot stripped, default ports
// (80/http, 443/https) dropped, non-default ports kept as host:port so
// localhost:3000 and localhost:8080 get separate notes. Returns "" for
// input that has no usable host.
export function normalizeHost(input: string): string {
  const raw = input.trim();
  if (!raw) return "";
  let hostname = "";
  let port = "";
  let scheme = "";
  // Ardia plugins run in a QuickJS VM with no URL global: parse by hand.
  const parsed = /^(?:(https?):\/\/)?(?:[^@/]+@)?(\[[^\]]+\]|[a-z0-9.-]+)(?::(\d+))?/i.exec(raw.replace(/^\/\//, ""));
  const parsedHost = parsed ? parsed[2].toLowerCase() : "";
  if (parsed && (parsedHost.includes(".") || parsedHost === "localhost" || parsedHost.startsWith("["))) {
    scheme = (parsed[1] ?? "https").toLowerCase();
    hostname = parsed[2].toLowerCase();
    port = parsed[3] ?? "";
  } else {
    // Bare "host:port/path" or similar that URL rejected: take the first
    // segment and split a trailing :digits port manually.
    const segment = raw.split(/[/?#]/)[0].toLowerCase();
    const match = /^(.*):(\d{1,5})$/.exec(segment);
    if (match && !segment.startsWith("[")) {
      hostname = match[1];
      port = match[2];
    } else {
      hostname = segment;
    }
  }
  hostname = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (hostname.startsWith("www.")) hostname = hostname.slice(4);
  if (!hostname || hostname.length > LIMITS.MAX_HOST_CHARS) return "";
  if (!/^[a-z0-9._:-]+$/.test(hostname)) return "";
  if (hostname.startsWith(".") || hostname.includes("..")) return "";
  const isDefaultPort =
    (scheme === "http" && port === "80") ||
    (scheme === "https" && port === "443") ||
    port === "80" ||
    port === "443";
  // A bare host with :80/:443 is treated as the default-port site; a URL
  // with an explicit non-default port keeps it.
  if (port && !isDefaultPort) return `${hostname}:${port}`;
  return hostname;
}

export function hostOf(url: string): string {
  return normalizeHost(url);
}

function splitHostPort(host: string): { hostname: string; port: string } {
  const match = /^(.*):(\d{1,5})$/.exec(host);
  if (match && !host.includes("::")) return { hostname: match[1], port: match[2] };
  return { hostname: host, port: "" };
}

function minLabels(hostname: string): number {
  const labels = hostname.split(".");
  if (labels.length >= 2 && MULTI_LABEL_SUFFIXES.has(labels.slice(-2).join("."))) return 3;
  return 2;
}

// Parent domains of a host, nearest first, stopping at the registrable
// domain. app.monarch.com -> [monarch.com]; a.b.example.co.uk ->
// [b.example.co.uk, example.co.uk]. IPs and single labels have no parents.
export function parentHosts(host: string): string[] {
  const normalized = normalizeHost(host);
  if (!normalized) return [];
  const { hostname, port } = splitHostPort(normalized);
  if (isIpv4(hostname) || hostname.includes(":") || !hostname.includes(".")) return [];
  const labels = hostname.split(".");
  const floor = minLabels(hostname);
  const parents: string[] = [];
  for (let drop = 1; labels.length - drop >= floor; drop += 1) {
    const parent = labels.slice(drop).join(".");
    parents.push(port ? `${parent}:${port}` : parent);
  }
  return parents;
}

export function hostChain(host: string): string[] {
  const normalized = normalizeHost(host);
  if (!normalized) return [];
  return [normalized, ...parentHosts(normalized)];
}

// Safe filename for a host: app.monarch.com.md, localhost_3000.md.
// The frontmatter "host:" field stays authoritative on load, so the
// filename only needs to be stable and collision-free for real hosts.
export function filenameForHost(host: string): string {
  const normalized = normalizeHost(host) || "unknown-host";
  const safe = normalized
    .replace(/:/g, "_")
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/^\.+/, "")
    .replace(/\.\.+/g, ".");
  return `${safe || "unknown-host"}.md`;
}

// Best-effort inverse of filenameForHost (a trailing _<digits> reads back
// as a port). Used only when a file's frontmatter has no host.
export function hostFromFilename(filename: string): string {
  const base = filename.replace(/\.md$/i, "").toLowerCase();
  const portMatch = /^(.*)_(\d{1,5})$/.exec(base);
  const candidate = portMatch ? `${portMatch[1]}:${portMatch[2]}` : base;
  return normalizeHost(candidate);
}

export function dateStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Quote a YAML scalar when plain form would be ambiguous. JSON string
// syntax is valid YAML double-quoted style, so it doubles as the escaper
// (same approach as Clipper's frontmatter).
export function yamlScalar(value: string): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) return '""';
  if (/[:#\[\]{}&*!|>'"%@`,]/.test(clean) || /^[-?:,[\]{}#&*!|>'"%@`]/.test(clean) || /^(true|false|null|yes|no|on|off)$/i.test(clean) || /^-?\d/.test(clean)) {
    return JSON.stringify(clean);
  }
  return clean;
}

function parseYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return typeof parsed === "string" ? parsed : trimmed;
    } catch {
      return trimmed.replace(/^"|"$/g, "");
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function serializeNote(note: SiteNote): string {
  const clean = sanitizeNote(note, note.host);
  const frontmatter = [
    "---",
    `host: ${yamlScalar(clean.host)}`,
    `title: ${yamlScalar(clean.title)}`,
    `createdAt: ${clean.createdAt}`,
    `updatedAt: ${clean.updatedAt}`,
    `pinned: ${clean.pinned ? "true" : "false"}`,
    "---",
  ].join("\n");
  const body = clean.body.replace(/\s+$/, "");
  return body ? `${frontmatter}\n\n${body}\n` : `${frontmatter}\n`;
}

// Parse a note file. Tolerant of hand edits: unknown frontmatter keys are
// ignored, a missing frontmatter block means the whole file is the body,
// and the host falls back to the filename-derived host.
export function parseNote(text: string, fallbackHost = ""): SiteNote {
  let body = text.replace(/\r\n?/g, "\n");
  const meta: Record<string, string> = {};
  if (body.startsWith("---")) {
    const end = body.indexOf("\n---", 3);
    if (end >= 0) {
      for (const line of body.slice(3, end).split("\n")) {
        const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line.trim());
        if (match) meta[match[1].toLowerCase()] = parseYamlScalar(match[2]);
      }
      body = body.slice(end + 4).replace(/^\n+/, "");
    }
  }
  return sanitizeNote(
    {
      host: meta.host ?? "",
      title: meta.title ?? "",
      createdAt: meta.createdat ?? "",
      updatedAt: meta.updatedat ?? "",
      pinned: /^(true|yes)$/i.test(meta.pinned ?? ""),
      body,
    },
    fallbackHost,
  );
}

function validIsoOr(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

// Coerce untrusted note data (disk, panel input) into a bounded SiteNote.
export function sanitizeNote(raw: Partial<SiteNote> | Record<string, unknown>, fallbackHost = ""): SiteNote {
  const record = (raw ?? {}) as Record<string, unknown>;
  const host =
    normalizeHost(typeof record.host === "string" ? record.host : "") ||
    normalizeHost(fallbackHost) ||
    "unknown-host";
  const now = new Date().toISOString();
  const createdAt = validIsoOr(record.createdAt, now);
  const updatedAt = validIsoOr(record.updatedAt, createdAt);
  const titleRaw = typeof record.title === "string" ? record.title : "";
  const title = titleRaw.replace(/\s+/g, " ").trim().slice(0, LIMITS.MAX_TITLE_CHARS) || host;
  const bodyRaw = typeof record.body === "string" ? record.body : "";
  const body = bodyRaw.replace(/\r\n?/g, "\n").replace(/\s+$/, "").slice(0, LIMITS.MAX_BODY_CHARS);
  return {
    host,
    title,
    createdAt,
    updatedAt,
    pinned: record.pinned === true,
    body,
  };
}

export function newNote(host: string, title = "", now = new Date()): SiteNote {
  const iso = now.toISOString();
  return sanitizeNote({ host, title, createdAt: iso, updatedAt: iso, pinned: false, body: "" });
}

// One dated bullet for the quick-add box: "- [2026-12-16] text".
// Multi-line input collapses to one line; the bullet is capped.
export function formatQuickAdd(text: string, date = new Date()): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, LIMITS.MAX_QUICK_ADD_CHARS);
  if (!clean) return "";
  return `- [${dateStamp(date)}] ${clean}`;
}

export function appendQuickAdd(body: string, text: string, date = new Date()): string {
  const bullet = formatQuickAdd(text, date);
  if (!bullet) return body.slice(0, LIMITS.MAX_BODY_CHARS);
  const base = body.replace(/\s+$/, "");
  const next = base ? `${base}\n${bullet}` : bullet;
  return next.slice(0, LIMITS.MAX_BODY_CHARS);
}

// Append free text (clipboard paste) as its own block.
export function appendBlock(body: string, text: string): string {
  const block = text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
  if (!block) return body.slice(0, LIMITS.MAX_BODY_CHARS);
  const base = body.replace(/\s+$/, "");
  const next = base ? `${base}\n\n${block}` : block;
  return next.slice(0, LIMITS.MAX_BODY_CHARS);
}

// Pinned first, then most recently updated, host as a stable tiebreak.
export function sortNotes(notes: readonly SiteNote[]): SiteNote[] {
  return [...notes].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const byDate = b.updatedAt.localeCompare(a.updatedAt);
    return byDate !== 0 ? byDate : a.host.localeCompare(b.host);
  });
}

// Every whitespace-separated token must appear in host, title, or body.
export function matchesSearch(note: SiteNote, query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${note.host} ${note.title} ${note.body}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function searchNotes(notes: readonly SiteNote[], query: string): SiteNote[] {
  return sortNotes(notes.filter((note) => matchesSearch(note, query)));
}

// Exact host wins; otherwise the nearest parent domain's note is
// inherited (a monarch.com note shows on app.monarch.com).
export function resolveForHost(notes: readonly SiteNote[], hostOrUrl: string): NoteResolution {
  const forHost = normalizeHost(hostOrUrl);
  if (!forHost) return { kind: "none", note: null, forHost: "", matchedHost: "" };
  const byHost = new Map(notes.map((note) => [note.host, note]));
  for (const candidate of hostChain(forHost)) {
    const note = byHost.get(candidate);
    if (note) {
      return {
        kind: candidate === forHost ? "own" : "inherited",
        note,
        forHost,
        matchedHost: candidate,
      };
    }
  }
  return { kind: "none", note: null, forHost, matchedHost: "" };
}

export function previewText(body: string, max = LIMITS.MAX_PREVIEW_CHARS): string {
  const clean = body.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1))}…`;
}
