import assert from "node:assert/strict";
import test from "node:test";
import {
  articleToMarkdown,
  blocksFromTree,
  blocksToMarkdown,
  linkDensity,
  patternForUrl,
  pickContainer,
  readingTimeMinutes,
  sanitizeArticle,
  sanitizeBlocks,
  scoreContainer,
  wordCount,
  type NodeTree,
} from "../src/extract.ts";

function node(tag: string, text: string, children: NodeTree[] = [], linkText = ""): NodeTree {
  return { tag, text, linkText, children };
}

function paragraph(text: string): NodeTree {
  return node("p", text);
}

const LONG_PARA =
  "The harbour town woke before dawn, and the fishing boats were already moving through the mist toward the open water beyond the breakwater.";

function articleTree(): NodeTree {
  return node("div", "x".repeat(0), [
    node("h2", "A morning on the water"),
    paragraph(LONG_PARA),
    paragraph("By seven the market square was full of crates, gulls, and the smell of salt and diesel hanging over the cobblestones."),
    node("blockquote", "The sea gives nothing back for free."),
    paragraph("Old Tomas, who has mended nets here for fifty years, laughed when asked whether the work had changed much in his lifetime."),
    node("ul", "nets ropes sails", [
      node("li", "Mend the nets"),
      node("li", "Coil the ropes"),
      node("li", "Check the sails"),
    ]),
    { tag: "img", text: "", linkText: "", children: [], src: "https://example.com/harbour.jpg", alt: "Boats in the harbour" },
  ]);
}

function articleText(tree: NodeTree): string {
  const parts = [tree.text];
  for (const child of tree.children) parts.push(articleText(child));
  return parts.join(" ");
}

// Rebuilds a tree with realistic aggregate text/linkText on every node,
// the way the in-page script produces it.
function aggregate(tree: NodeTree): NodeTree {
  const children = tree.children.map(aggregate);
  const text = [tree.tag === "p" || tree.tag === "h2" || tree.tag === "li" || tree.tag === "blockquote" ? tree.text : "", ...children.map((c) => c.text)]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const linkText = children.map((c) => c.linkText).join(" ").trim();
  return { ...tree, children, text: tree.children.length === 0 ? tree.text : text, linkText };
}

test("patternForUrl builds an exact-host pattern for web URLs only", () => {
  assert.equal(patternForUrl("https://www.example.com/news/story?id=3"), "*://www.example.com/*");
  assert.equal(patternForUrl("http://blog.example.org/post"), "*://blog.example.org/*");
  assert.equal(patternForUrl("about:blank"), null);
  assert.equal(patternForUrl("file:///tmp/x.html"), null);
  assert.equal(patternForUrl("not a url"), null);
});

test("scoreContainer rewards long link-light text and punishes link farms", () => {
  const article = aggregate(articleTree());
  assert.ok(scoreContainer(article) > 500);

  const navLinks = Array.from({ length: 30 }, (_, i) => node("a", `Section link number ${i} with descriptive text`, [], `Section link number ${i} with descriptive text`));
  const linkFarm = aggregate(node("div", "", navLinks));
  linkFarm.linkText = linkFarm.text;
  assert.ok(linkDensity(linkFarm) > 0.9);
  assert.ok(scoreContainer(linkFarm) < scoreContainer(article) / 4);

  assert.equal(scoreContainer(node("div", "too short")), 0);
});

test("pickContainer chooses the article container over nav and sidebar", () => {
  const article = aggregate(articleTree());
  const nav = aggregate(
    node("nav", "", [
      node("a", "Home", [], "Home"),
      node("a", "News", [], "News"),
      node("a", "Sport", [], "Sport"),
      node("a", "Weather", [], "Weather"),
    ]),
  );
  const sidebar = aggregate(
    node("aside", "", [
      paragraph("Subscribe to our newsletter for daily headlines and offers."),
      paragraph("Most read: ten stories you might have missed this week."),
    ]),
  );
  const body = aggregate(node("body", "", [nav, node("div", "", [article, sidebar])]));
  const picked = pickContainer(body);
  assert.ok(picked);
  assert.deepEqual(picked.path, [1, 0]);
  assert.ok(picked.node.text.includes("harbour town"));
});

test("pickContainer prefers a semantic article/main container when scores are close", () => {
  const article = aggregate(
    node("article", "", [
      paragraph(LONG_PARA),
      paragraph("Second paragraph with enough text to count toward the article score here, describing the market square in more detail."),
    ]),
  );
  const wrapper = aggregate(node("div", "", [article, paragraph("A stray caption paragraph that lives outside the article element itself.")]));
  const body = aggregate(node("body", "", [wrapper]));
  const picked = pickContainer(body);
  assert.ok(picked);
  assert.equal(picked.node.tag, "article");
});

test("pickContainer returns null when nothing looks like an article", () => {
  const body = aggregate(
    node("body", "", [node("div", "", [node("a", "Buy now", [], "Buy now"), node("a", "Sign up", [], "Sign up")]), node("div", "short")]),
  );
  assert.equal(pickContainer(body), null);
});

test("blocksFromTree emits blocks in document order with quote and list handling", () => {
  const blocks = blocksFromTree(aggregate(articleTree()));
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["h2", "p", "p", "quote", "p", "li", "li", "li", "img"],
  );
  assert.equal(blocks[0].text, "A morning on the water");
  assert.equal(blocks[3].text, "The sea gives nothing back for free.");
  assert.equal(blocks[5].text, "Mend the nets");
  assert.equal(blocks[8].src, "https://example.com/harbour.jpg");
  assert.equal(blocks[8].alt, "Boats in the harbour");
});

test("blocksFromTree skips nav subtrees and dedupes consecutive paragraphs", () => {
  const tree = aggregate(
    node("div", "", [
      node("nav", "", [paragraph("Menu paragraph that should never become a block.")]),
      paragraph("Same paragraph twice."),
      paragraph("Same paragraph twice."),
      paragraph("A different closing paragraph."),
    ]),
  );
  const blocks = blocksFromTree(tree);
  assert.deepEqual(
    blocks.map((b) => b.text),
    ["Same paragraph twice.", "A different closing paragraph."],
  );
});

test("blocksFromTree caps at 400 blocks", () => {
  const many = aggregate(node("div", "", Array.from({ length: 500 }, (_, i) => paragraph(`Paragraph number ${i} with some text.`))));
  assert.equal(blocksFromTree(many).length, 400);
});

test("blocksToMarkdown converts every block kind", () => {
  const md = blocksToMarkdown([
    { kind: "h2", text: "Section title" },
    { kind: "p", text: "A paragraph with [brackets] and *stars*." },
    { kind: "h3", text: "Subsection" },
    { kind: "quote", text: "Wise words." },
    { kind: "li", text: "First item" },
    { kind: "li", text: "Second item" },
    { kind: "p", text: "After the list." },
    { kind: "img", src: "https://example.com/a.jpg", alt: "A photo" },
  ]);
  assert.ok(md.includes("## Section title"));
  assert.ok(md.includes("A paragraph with \\[brackets\\] and \\*stars\\*."));
  assert.ok(md.includes("### Subsection"));
  assert.ok(md.includes("> Wise words."));
  assert.ok(md.includes("- First item\n- Second item"));
  assert.ok(md.includes("After the list."));
  assert.ok(md.includes("![A photo](https://example.com/a.jpg)"));
});

test("articleToMarkdown includes title and byline", () => {
  const md = articleToMarkdown({
    title: "The Harbour Town",
    byline: "By A. Reporter",
    blocks: [{ kind: "p", text: "Body text." }],
  });
  assert.ok(md.startsWith("# The Harbour Town"));
  assert.ok(md.includes("*By A. Reporter*"));
  assert.ok(md.includes("Body text."));
});

test("reading time uses 200 words per minute, minimum one minute", () => {
  const words = (n: number) => ({ kind: "p" as const, text: Array.from({ length: n }, () => "word").join(" ") });
  assert.equal(wordCount([words(450)]), 450);
  assert.equal(readingTimeMinutes([words(450)]), 3);
  assert.equal(readingTimeMinutes([words(50)]), 1);
  assert.equal(readingTimeMinutes([]), 0);
  assert.equal(readingTimeMinutes([{ kind: "img", src: "https://x.test/a.jpg", alt: "ignored words here" }]), 0);
});

test("sanitizeBlocks drops invalid entries and caps the list", () => {
  const blocks = sanitizeBlocks([
    { kind: "p", text: "  Keep me  " },
    { kind: "script", text: "drop" },
    { kind: "img", src: "javascript:alert(1)", alt: "drop" },
    { kind: "img", src: "https://example.com/ok.jpg", alt: "keep" },
    { kind: "p", text: "" },
    "nonsense",
    null,
  ]);
  assert.deepEqual(blocks, [
    { kind: "p", text: "Keep me" },
    { kind: "img", src: "https://example.com/ok.jpg", alt: "keep" },
  ]);
  assert.deepEqual(sanitizeBlocks("nope"), []);
});

test("sanitizeArticle normalizes title, byline, and blocks", () => {
  const article = sanitizeArticle({
    title: "  Spaced   Title ",
    byline: "By  Someone",
    blocks: [{ kind: "h2", text: "Head" }],
  });
  assert.equal(article.title, "Spaced Title");
  assert.equal(article.byline, "By Someone");
  assert.equal(article.blocks.length, 1);
  assert.deepEqual(sanitizeArticle(null), { title: "", byline: "", blocks: [] });
});
