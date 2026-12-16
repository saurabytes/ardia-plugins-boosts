// Reader pure logic: article-container scoring over a simplified DOM tree,
// tree -> blocks extraction, blocks -> Markdown, and reading-time math.
// No host imports — everything here is testable on fixture trees. The
// in-page extractor script (extractor.ts) builds the tree from the live
// DOM; the engine scores it here and asks the script to walk the winner.

export type BlockKind = "p" | "h2" | "h3" | "quote" | "li" | "img";

export interface Block {
  kind: BlockKind;
  text?: string;
  src?: string;
  alt?: string;
}

export interface Article {
  title: string;
  byline: string;
  blocks: Block[];
}

// Simplified DOM tree built by the in-page script. `text` is the node's
// normalized descendant text; `linkText` is the part of it inside <a>
// elements. `src`/`alt` are set for img nodes.
export interface NodeTree {
  tag: string;
  text: string;
  linkText: string;
  children: NodeTree[];
  src?: string;
  alt?: string;
}

export const LIMITS = {
  MAX_BLOCKS: 400,
  MAX_TEXT_CHARS: 20000,
  MAX_TITLE_CHARS: 300,
  MAX_BYLINE_CHARS: 200,
  MIN_CONTAINER_TEXT: 250,
  MIN_PARAGRAPH_CHARS: 40,
  WORDS_PER_MINUTE: 200,
} as const;

const SKIP_SUBTREES = new Set(["nav", "header", "footer", "aside", "form", "script", "style", "noscript", "svg", "iframe", "button", "select", "textarea"]);
const SEMANTIC_TAGS = new Set(["article", "main"]);

export function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

// Ardia plugins run in a QuickJS VM with no URL global: parse by hand.
export function hostOf(url: string): string {
  const match = /^(?:https?:\/\/)?(?:[^@/]+@)?([a-z0-9.-]+)/i.exec(url.trim());
  if (!match) return "";
  const host = match[1].toLowerCase();
  return host === "localhost" || host.includes(".") ? host : "";
}

// Exact-host match pattern for the tab being read: extraction only needs
// to run on that tab's own pages after the reload.
export function patternForUrl(url: string): string | null {
  if (!isWebUrl(url)) return null;
  const host = hostOf(url);
  if (!host) return null;
  return `*://${host}/*`;
}

// ---------- container scoring ----------

export function linkDensity(node: NodeTree): number {
  const total = node.text.length;
  if (total === 0) return 1;
  return Math.min(1, node.linkText.length / total);
}

// Paragraph walks never descend into chrome subtrees (nav/aside/header/
// footer/form): their paragraphs must not inflate an ancestor's score.
function walkParagraphs(node: NodeTree, visit: (paragraph: NodeTree) => void): void {
  const walk = (current: NodeTree): void => {
    if (current.tag === "p") visit(current);
    for (const child of current.children) {
      if (!SKIP_SUBTREES.has(child.tag)) walk(child);
    }
  };
  walk(node);
}

export function countParagraphs(node: NodeTree, minChars: number = LIMITS.MIN_PARAGRAPH_CHARS): number {
  let count = 0;
  walkParagraphs(node, (paragraph) => {
    if (paragraph.text.length >= minChars) count += 1;
  });
  return count;
}

// Total characters living inside real paragraphs — the mass that makes a
// container an article rather than chrome around one.
export function paragraphMass(node: NodeTree, minChars: number = LIMITS.MIN_PARAGRAPH_CHARS): number {
  let mass = 0;
  walkParagraphs(node, (paragraph) => {
    if (paragraph.text.length >= minChars) mass += paragraph.text.length;
  });
  return mass;
}

// Text-density score over paragraph mass: long, link-light,
// paragraph-rich containers win. Link density is squared so
// navigation/sidebar link farms collapse fast. Scoring paragraph mass
// (not raw text) keeps ancestors from winning just by containing more
// chrome; pickContainer additionally prefers the tightest container.
export function scoreContainer(node: NodeTree): number {
  const mass = paragraphMass(node);
  if (mass < LIMITS.MIN_CONTAINER_TEXT) return 0;
  const density = linkDensity(node);
  const paragraphs = countParagraphs(node);
  return mass * (1 - density) * (1 - density) + paragraphs * 50;
}

export interface PickedContainer {
  node: NodeTree;
  path: number[]; // child indices from the tree root
  score: number;
}

interface Candidate {
  node: NodeTree;
  path: number[];
  score: number;
  semantic: boolean;
}

// Picks the article container. Ancestors accumulate their descendants'
// paragraph mass, so the winner is the *tightest* (deepest) candidate
// scoring at least 75% of the best score — that strips wrappers, sidebars,
// and page chrome. <article>/<main> candidates are preferred when they
// score at least 60% of the best. Returns null when nothing looks like
// an article.
export function pickContainer(root: NodeTree): PickedContainer | null {
  const candidates: Candidate[] = [];
  const walk = (node: NodeTree, path: number[]): void => {
    if (!SKIP_SUBTREES.has(node.tag)) {
      const score = scoreContainer(node);
      if (score > 0) {
        candidates.push({ node, path, score, semantic: SEMANTIC_TAGS.has(node.tag) });
      }
    }
    node.children.forEach((child, index) => walk(child, [...path, index]));
  };
  walk(root, []);
  if (candidates.length === 0) return null;

  const best = candidates.reduce((a, b) => (b.score > a.score ? b : a));
  const semantic = candidates.filter((candidate) => candidate.semantic);
  const pool =
    semantic.length > 0 && semantic.some((candidate) => candidate.score >= best.score * 0.6) ? semantic : candidates;
  const poolBest = pool.reduce((a, b) => (b.score > a.score ? b : a));
  const eligible = pool.filter((candidate) => candidate.score >= poolBest.score * 0.75);
  const winner = eligible.reduce((a, b) => {
    if (b.path.length !== a.path.length) return b.path.length > a.path.length ? b : a;
    return b.score > a.score ? b : a;
  });
  return { node: winner.node, path: winner.path, score: winner.score };
}

export function nodeAtPath(root: NodeTree, path: number[]): NodeTree | null {
  let node: NodeTree | null = root;
  for (const index of path) {
    node = node?.children[index] ?? null;
    if (!node) return null;
  }
  return node;
}

// ---------- tree -> blocks ----------

function liText(node: NodeTree): string {
  // Text of a list item excluding nested lists (they get their own items).
  const parts: string[] = [];
  const walk = (current: NodeTree): void => {
    for (const child of current.children) {
      if (child.tag === "ul" || child.tag === "ol") continue;
      if (child.children.length === 0) {
        if (child.text) parts.push(child.text);
      } else {
        walk(child);
      }
    }
  };
  if (node.children.length === 0) return node.text;
  walk(node);
  return normalizeText(parts.join(" "));
}

// Walks a container subtree in document order and emits article blocks.
// Used as the engine-side fallback when the in-page block walk returns
// nothing; the in-page walk mirrors these rules against the live DOM.
export function blocksFromTree(container: NodeTree): Block[] {
  const blocks: Block[] = [];
  const push = (block: Block): void => {
    if (blocks.length >= LIMITS.MAX_BLOCKS) return;
    if (block.kind === "p" && blocks.length > 0) {
      const previous = blocks[blocks.length - 1];
      if (previous.kind === "p" && previous.text === block.text) return;
    }
    blocks.push(block);
  };

  const walk = (node: NodeTree): void => {
    if (blocks.length >= LIMITS.MAX_BLOCKS) return;
    if (SKIP_SUBTREES.has(node.tag)) return;
    switch (node.tag) {
      case "h2":
      case "h3": {
        const text = normalizeText(node.text);
        if (text) push({ kind: node.tag, text });
        return;
      }
      case "p": {
        const text = normalizeText(node.text);
        if (text.length >= 2) push({ kind: "p", text });
        return;
      }
      case "blockquote": {
        const text = normalizeText(node.text);
        if (text) push({ kind: "quote", text });
        return; // inner paragraphs are part of the quote
      }
      case "li": {
        const text = liText(node);
        if (text) push({ kind: "li", text });
        // Nested list items still get their own blocks.
        for (const child of node.children) {
          if (child.tag === "ul" || child.tag === "ol") walk(child);
        }
        return;
      }
      case "img": {
        if (node.src && /^https?:\/\//i.test(node.src)) {
          push({ kind: "img", src: node.src, alt: normalizeText(node.alt ?? "") });
        }
        return;
      }
      default:
        for (const child of node.children) walk(child);
    }
  };

  walk(container);
  return blocks;
}

// ---------- blocks -> markdown ----------

function escapeMarkdownText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/([`*_[\]])/g, "\\$1");
}

export function blocksToMarkdown(blocks: Block[]): string {
  const lines: string[] = [];
  let inList = false;
  for (const block of blocks) {
    if (block.kind === "li") {
      lines.push(`- ${escapeMarkdownText(normalizeText(block.text ?? ""))}`);
      inList = true;
      continue;
    }
    if (inList) {
      lines.push("");
      inList = false;
    }
    switch (block.kind) {
      case "h2":
        lines.push(`## ${escapeMarkdownText(normalizeText(block.text ?? ""))}`, "");
        break;
      case "h3":
        lines.push(`### ${escapeMarkdownText(normalizeText(block.text ?? ""))}`, "");
        break;
      case "quote": {
        const text = normalizeText(block.text ?? "");
        for (const line of text.split("\n")) lines.push(`> ${escapeMarkdownText(line)}`);
        lines.push("");
        break;
      }
      case "img":
        if (block.src && /^https?:\/\//i.test(block.src)) {
          lines.push(`![${escapeMarkdownText(normalizeText(block.alt ?? ""))}](${block.src})`, "");
        }
        break;
      case "p":
        lines.push(escapeMarkdownText(normalizeText(block.text ?? "")), "");
        break;
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function articleToMarkdown(article: Article): string {
  const parts: string[] = [];
  const title = normalizeText(article.title);
  if (title) parts.push(`# ${escapeMarkdownText(title)}`);
  const byline = normalizeText(article.byline);
  if (byline) parts.push(`*${escapeMarkdownText(byline)}*`);
  const body = blocksToMarkdown(article.blocks);
  if (body) parts.push(body);
  return parts.join("\n\n");
}

// ---------- reading time ----------

export function wordCount(blocks: Block[]): number {
  let words = 0;
  for (const block of blocks) {
    if (block.kind === "img") continue;
    const text = normalizeText(block.text ?? "");
    if (text) words += text.split(/\s+/).length;
  }
  return words;
}

export function readingTimeMinutes(blocks: Block[]): number {
  const words = wordCount(blocks);
  if (words === 0) return 0;
  return Math.max(1, Math.ceil(words / LIMITS.WORDS_PER_MINUTE));
}

// ---------- bridge payload sanitation ----------

const BLOCK_KINDS = new Set<BlockKind>(["p", "h2", "h3", "quote", "li", "img"]);

export function sanitizeBlocks(raw: unknown): Block[] {
  if (!Array.isArray(raw)) return [];
  const blocks: Block[] = [];
  for (const entry of raw) {
    if (blocks.length >= LIMITS.MAX_BLOCKS) break;
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const kind = record.kind;
    if (typeof kind !== "string" || !BLOCK_KINDS.has(kind as BlockKind)) continue;
    if (kind === "img") {
      const src = typeof record.src === "string" ? record.src.trim() : "";
      if (!/^https?:\/\//i.test(src)) continue;
      const alt = typeof record.alt === "string" ? normalizeText(record.alt).slice(0, 300) : "";
      blocks.push({ kind: "img", src, alt });
      continue;
    }
    const text = typeof record.text === "string" ? normalizeText(record.text).slice(0, LIMITS.MAX_TEXT_CHARS) : "";
    if (!text) continue;
    blocks.push({ kind: kind as BlockKind, text });
  }
  return blocks;
}

export function sanitizeArticle(raw: unknown): Article {
  const record = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    title: typeof record.title === "string" ? normalizeText(record.title).slice(0, LIMITS.MAX_TITLE_CHARS) : "",
    byline: typeof record.byline === "string" ? normalizeText(record.byline).slice(0, LIMITS.MAX_BYLINE_CHARS) : "",
    blocks: sanitizeBlocks(record.blocks),
  };
}

export function sanitizeTree(raw: unknown, depth = 0): NodeTree | null {
  if (!raw || typeof raw !== "object" || depth > 16) return null;
  const record = raw as Record<string, unknown>;
  const tag = typeof record.tag === "string" ? record.tag.toLowerCase().slice(0, 32) : "";
  if (!tag) return null;
  const children: NodeTree[] = [];
  if (Array.isArray(record.children)) {
    for (const child of record.children.slice(0, 500)) {
      const clean = sanitizeTree(child, depth + 1);
      if (clean) children.push(clean);
    }
  }
  const node: NodeTree = {
    tag,
    text: typeof record.text === "string" ? record.text.slice(0, LIMITS.MAX_TEXT_CHARS * 4) : "",
    linkText: typeof record.linkText === "string" ? record.linkText.slice(0, LIMITS.MAX_TEXT_CHARS * 4) : "",
    children,
  };
  if (tag === "img") {
    if (typeof record.src === "string") node.src = record.src.slice(0, 2048);
    if (typeof record.alt === "string") node.alt = record.alt.slice(0, 300);
  }
  return node;
}
