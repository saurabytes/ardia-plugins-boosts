import assert from "node:assert/strict";
import test from "node:test";
import {
  LIMITS,
  buildFrontmatter,
  buildMarkdown,
  clipFilename,
  dateStamp,
  hostOf,
  isWebUrl,
  normalizeParagraphs,
  parseFrontmatter,
  patternForHost,
  sanitizeCapture,
  slugify,
  yamlScalar,
} from "../src/clip.ts";

test("slugify normalizes titles into filename-safe slugs", () => {
  assert.equal(slugify("Hello, World!"), "hello-world");
  assert.equal(slugify("Café Über Alles — Part 2"), "cafe-uber-alles-part-2");
  assert.equal(slugify("  Multiple   spaces---and___underscores  "), "multiple-spaces-and-underscores");
  assert.equal(slugify(""), "clip");
  assert.equal(slugify("!!!"), "clip");
  const long = slugify("word ".repeat(40));
  assert.ok(long.length <= LIMITS.SLUG_MAX);
  assert.ok(!long.endsWith("-"));
});

test("slugify survives a runtime without String.prototype.normalize", () => {
  // Ardia's QuickJS VM lacks the URL global; slugify must degrade, not throw,
  // if normalize is ever missing too.
  const original = String.prototype.normalize;
  String.prototype.normalize = () => {
    throw new Error("normalize is not defined");
  };
  try {
    assert.equal(slugify("Hello, World!"), "hello-world");
    assert.equal(slugify("Café"), "caf");
  } finally {
    String.prototype.normalize = original;
  }
});

test("dateStamp formats local YYYY-MM-DD", () => {
  assert.equal(dateStamp(new Date(2026, 11, 16)), "2026-12-16");
  assert.equal(dateStamp(new Date(2027, 0, 5)), "2027-01-05");
});

test("hostOf, isWebUrl, and patternForHost", () => {
  assert.equal(hostOf("https://www.Example.com/path?q=1"), "www.example.com");
  assert.equal(hostOf("not a url"), "");
  assert.equal(isWebUrl("https://example.com"), true);
  assert.equal(isWebUrl("http://example.com"), true);
  assert.equal(isWebUrl("file:///tmp/x"), false);
  assert.equal(patternForHost("www.example.com"), "*://*.example.com/*");
  assert.equal(patternForHost("docs.example.com"), "*://*.docs.example.com/*");
});

test("yamlScalar quotes only when needed", () => {
  assert.equal(yamlScalar("Plain Title"), "Plain Title");
  assert.equal(yamlScalar("Title: With Colon"), '"Title: With Colon"');
  assert.equal(yamlScalar("https://example.com/a?b=1"), '"https://example.com/a?b=1"');
  assert.equal(yamlScalar('Has "quotes"'), '"Has \\"quotes\\""');
  assert.equal(yamlScalar(""), '""');
  assert.equal(yamlScalar("  spaced   out  "), "spaced out");
});

test("buildFrontmatter and parseFrontmatter round-trip", () => {
  const meta = {
    title: "Research: A Study",
    url: "https://example.com/study",
    clipped: "2026-12-16T06:00:00.000Z",
    source: "example.com",
  };
  const text = `${buildFrontmatter(meta)}\n\n# Research: A Study\n`;
  assert.deepEqual(parseFrontmatter(text), meta);
  assert.deepEqual(parseFrontmatter("# No frontmatter\n"), {});
  assert.deepEqual(parseFrontmatter("---\ntitle: Hand Edited\nunknown: x\n---\n"), { title: "Hand Edited" });
});

test("normalizeParagraphs cleans raw page text", () => {
  assert.equal(normalizeParagraphs("First  para.\n\n\nSecond\tpara.\n"), "First para.\n\nSecond para.");
  assert.equal(normalizeParagraphs("Line one\r\nLine two\r\n"), "Line one\n\nLine two");
  assert.equal(normalizeParagraphs("   \n\n  "), "");
  assert.equal(normalizeParagraphs("Single"), "Single");
});

test("buildMarkdown puts the selection under its heading, page text after", () => {
  const md = buildMarkdown(
    {
      title: "My Article",
      url: "https://www.example.com/article",
      selection: "The key sentence.",
      mainText: "Full body paragraph.",
    },
    "2026-12-16T06:00:00.000Z",
  );
  assert.ok(md.startsWith("---\n"));
  assert.ok(md.includes("title: My Article"));
  assert.ok(md.includes("source: www.example.com"));
  assert.ok(md.includes("# My Article"));
  assert.ok(md.includes("## Selection\n\nThe key sentence."));
  assert.ok(md.includes("## Page text\n\nFull body paragraph."));
  assert.ok(md.indexOf("## Selection") < md.indexOf("## Page text"));
});

test("buildMarkdown falls back to page text, then to a placeholder", () => {
  const pageOnly = buildMarkdown(
    { title: "T", url: "https://example.com", selection: "  ", mainText: "Body only." },
    "2026-12-16T06:00:00.000Z",
  );
  assert.ok(!pageOnly.includes("## Selection"));
  assert.ok(pageOnly.includes("Body only."));

  const empty = buildMarkdown({ title: "", url: "https://example.com", selection: "", mainText: "" }, "2026-12-16T06:00:00.000Z");
  assert.ok(empty.includes("# Untitled"));
  assert.ok(empty.includes("No readable text"));
});

test("clipFilename dedupes with -2, -3 suffixes", () => {
  const date = new Date(2026, 11, 16);
  assert.equal(clipFilename(date, "My Article", new Set()), "2026-12-16-my-article.md");
  assert.equal(
    clipFilename(date, "My Article", new Set(["2026-12-16-my-article.md"])),
    "2026-12-16-my-article-2.md",
  );
  assert.equal(
    clipFilename(date, "My Article", new Set(["2026-12-16-my-article.md", "2026-12-16-my-article-2.md"])),
    "2026-12-16-my-article-3.md",
  );
});

test("sanitizeCapture coerces and caps bridge payloads", () => {
  const capture = sanitizeCapture({
    title: "  Spaced   Title ",
    url: "https://example.com",
    selection: "x".repeat(LIMITS.MAX_SELECTION + 100),
    mainText: 42,
  });
  assert.equal(capture.title, "Spaced Title");
  assert.equal(capture.url, "https://example.com");
  assert.equal(capture.selection.length, LIMITS.MAX_SELECTION);
  assert.equal(capture.mainText, "");
  assert.deepEqual(sanitizeCapture(null), { title: "", url: "", selection: "", mainText: "" });
});
