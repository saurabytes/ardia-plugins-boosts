import assert from "node:assert/strict";
import test from "node:test";
import {
  LIMITS,
  appendBlock,
  appendQuickAdd,
  filenameForHost,
  formatQuickAdd,
  hostChain,
  hostFromFilename,
  hostOf,
  matchesSearch,
  newNote,
  normalizeHost,
  parentHosts,
  parseNote,
  previewText,
  resolveForHost,
  sanitizeNote,
  searchNotes,
  serializeNote,
  sortNotes,
  type SiteNote,
} from "../src/notes.ts";

function note(host: string, patch: Partial<SiteNote> = {}): SiteNote {
  return {
    host,
    title: host,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    pinned: false,
    body: "",
    ...patch,
  };
}

test("normalizeHost strips www, case, scheme, path, and trailing dot", () => {
  assert.equal(normalizeHost("https://WWW.Monarch.COM/accounts?x=1"), "monarch.com");
  assert.equal(normalizeHost("www.example.com."), "example.com");
  assert.equal(normalizeHost("app.monarch.com"), "app.monarch.com");
  assert.equal(hostOf("https://sub.example.co.uk/a/b"), "sub.example.co.uk");
  assert.equal(normalizeHost(""), "");
  assert.equal(normalizeHost("not a host!!"), "");
});

test("normalizeHost drops default ports and keeps non-default ports", () => {
  assert.equal(normalizeHost("https://example.com:443/x"), "example.com");
  assert.equal(normalizeHost("http://example.com:80/x"), "example.com");
  assert.equal(normalizeHost("http://localhost:3000/app"), "localhost:3000");
  assert.equal(normalizeHost("localhost:8080"), "localhost:8080");
  assert.notEqual(normalizeHost("localhost:3000"), normalizeHost("localhost:8080"));
});

test("parentHosts walks to the registrable domain only", () => {
  assert.deepEqual(parentHosts("app.monarch.com"), ["monarch.com"]);
  assert.deepEqual(parentHosts("a.b.example.com"), ["b.example.com", "example.com"]);
  assert.deepEqual(parentHosts("monarch.com"), []);
  assert.deepEqual(parentHosts("a.b.example.co.uk"), ["b.example.co.uk", "example.co.uk"]);
  assert.deepEqual(parentHosts("www.app.example.co.uk"), ["example.co.uk"]);
  assert.deepEqual(parentHosts("127.0.0.1"), []);
  assert.deepEqual(parentHosts("localhost:3000"), []);
  assert.deepEqual(hostChain("app.monarch.com"), ["app.monarch.com", "monarch.com"]);
});

test("filenameForHost sanitizes ports and round-trips via hostFromFilename", () => {
  assert.equal(filenameForHost("app.monarch.com"), "app.monarch.com.md");
  assert.equal(filenameForHost("https://www.monarch.com/"), "monarch.com.md");
  assert.equal(filenameForHost("localhost:3000"), "localhost_3000.md");
  assert.equal(hostFromFilename("localhost_3000.md"), "localhost:3000");
  assert.equal(hostFromFilename("app.monarch.com.md"), "app.monarch.com");
  assert.ok(!filenameForHost("../../etc/passwd").includes("/"));
});

test("frontmatter round-trips host, quoted title, dates, pinned, and body", () => {
  const original = note("monarch.com", {
    title: "Monarch: quirks & notes",
    pinned: true,
    body: "# Monarch\n\n- [2026-12-16] CSV export hides pending rows.",
  });
  const text = serializeNote(original);
  assert.ok(text.startsWith("---\nhost: monarch.com\n"));
  assert.ok(text.includes('title: "Monarch: quirks & notes"'));
  assert.ok(text.includes("pinned: true"));
  const parsed = parseNote(text, "fallback.example");
  assert.equal(parsed.host, "monarch.com");
  assert.equal(parsed.title, "Monarch: quirks & notes");
  assert.equal(parsed.pinned, true);
  assert.equal(parsed.createdAt, original.createdAt);
  assert.equal(parsed.updatedAt, original.updatedAt);
  assert.equal(parsed.body, "# Monarch\n\n- [2026-12-16] CSV export hides pending rows.");
});

test("parseNote tolerates missing frontmatter, unknown keys, and hand edits", () => {
  const bare = parseNote("Just some text.\n\nMore.", "example.com");
  assert.equal(bare.host, "example.com");
  assert.equal(bare.body, "Just some text.\n\nMore.");

  const edited = parseNote(
    "---\nhost: Example.COM\ntitle: 'It''s fine'\npinned: yes\nextra: ignored\n---\n\nBody here.",
    "fallback.example",
  );
  assert.equal(edited.host, "example.com");
  assert.equal(edited.title, "It's fine");
  assert.equal(edited.pinned, true);
  assert.equal(edited.body, "Body here.");
});

test("sanitizeNote caps title and body, defaults title to host, repairs dates", () => {
  const clean = sanitizeNote({
    host: "HTTPS://WWW.Example.com/path",
    title: "  " + "x".repeat(500),
    createdAt: "not-a-date",
    updatedAt: "",
    pinned: "true" as unknown as boolean,
    body: "y".repeat(LIMITS.MAX_BODY_CHARS + 100),
  });
  assert.equal(clean.host, "example.com");
  assert.equal(clean.title.length, LIMITS.MAX_TITLE_CHARS);
  assert.equal(clean.body.length, LIMITS.MAX_BODY_CHARS);
  assert.equal(clean.pinned, false);
  assert.ok(!Number.isNaN(new Date(clean.createdAt).getTime()));
  assert.equal(sanitizeNote({ host: "a.example", title: "  " }).title, "a.example");
});

test("quick-add formats a dated bullet and appends cleanly", () => {
  const date = new Date(2026, 11, 16, 10, 30);
  assert.equal(formatQuickAdd("  export   is slow\n today ", date), "- [2026-12-16] export is slow today");
  assert.equal(formatQuickAdd("   ", date), "");
  assert.equal(appendQuickAdd("", "first", date), "- [2026-12-16] first");
  assert.equal(appendQuickAdd("Intro\n\n", "second", date), "Intro\n- [2026-12-16] second");
  assert.equal(appendQuickAdd("Keep", "  ", date), "Keep");
});

test("appendBlock separates pasted text with a blank line", () => {
  assert.equal(appendBlock("", "pasted"), "pasted");
  assert.equal(appendBlock("Existing.", "\n\npasted\n"), "Existing.\n\npasted");
  assert.equal(appendBlock("Existing.", "   "), "Existing.");
});

test("sortNotes puts pinned first, then most recently updated", () => {
  const sorted = sortNotes([
    note("old.example", { updatedAt: "2026-12-01T00:00:00.000Z" }),
    note("new.example", { updatedAt: "2026-12-15T00:00:00.000Z" }),
    note("pinned.example", { pinned: true, updatedAt: "2026-11-01T00:00:00.000Z" }),
  ]);
  assert.deepEqual(sorted.map((entry) => entry.host), ["pinned.example", "new.example", "old.example"]);
});

test("search matches every token across host, title, and body", () => {
  const notes = [
    note("monarch.com", { title: "Money quirks", body: "CSV export hides pending rows." }),
    note("daycare.example", { title: "Daycare", body: "Tour on Tuesday." }),
  ];
  assert.equal(matchesSearch(notes[0], "monarch csv"), true);
  assert.equal(matchesSearch(notes[0], "monarch tour"), false);
  assert.deepEqual(searchNotes(notes, "tour").map((entry) => entry.host), ["daycare.example"]);
  assert.equal(searchNotes(notes, "").length, 2);
});

test("resolveForHost prefers exact, then nearest parent, else none", () => {
  const notes = [note("monarch.com"), note("app.monarch.com"), note("example.com")];
  const own = resolveForHost(notes, "https://www.app.monarch.com/x");
  assert.equal(own.kind, "own");
  assert.equal(own.matchedHost, "app.monarch.com");

  const inherited = resolveForHost(notes, "api.app.monarch.com");
  assert.equal(inherited.kind, "inherited");
  assert.equal(inherited.matchedHost, "app.monarch.com");

  const parentOnly = resolveForHost([note("monarch.com")], "app.monarch.com");
  assert.equal(parentOnly.kind, "inherited");
  assert.equal(parentOnly.matchedHost, "monarch.com");

  const none = resolveForHost(notes, "unrelated.example");
  assert.equal(none.kind, "none");
  assert.equal(none.note, null);
  assert.equal(resolveForHost(notes, "ardia://settings").kind, "none");
});

test("newNote and previewText produce bounded, sensible values", () => {
  const created = newNote("https://www.example.com/a", "Example", new Date("2026-12-16T00:00:00.000Z"));
  assert.equal(created.host, "example.com");
  assert.equal(created.title, "Example");
  assert.equal(created.createdAt, created.updatedAt);
  assert.equal(previewText("  a   b\n c  "), "a b c");
  assert.ok(previewText("x".repeat(300)).endsWith("…"));
});
