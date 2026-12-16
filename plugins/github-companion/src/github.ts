// Pure GitHub logic for GitHub Companion: response mapping, check-run
// rollup, watched-repo parsing, and formatting. No host imports, so every
// function is unit-testable with fixture JSON.

export type CheckState = "passing" | "failing" | "pending" | "none";

export interface PrView {
  repo: string; // "owner/name"
  number: number;
  title: string;
  url: string;
  author: string;
  updatedAt: number; // epoch ms
  checks: CheckState;
  draft: boolean;
  mine: boolean;
  reviewRequested: boolean;
  headSha: string | null;
}

export interface SearchPr {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  updatedAt: number;
  draft: boolean;
}

export interface PullInfo {
  headSha: string | null;
  draft: boolean;
  reviewers: string[];
}

export const DEFAULT_REPOS = [
  "saurabytes/design-system",
  "saurabytes/ardia-plugins-boosts",
  "saurabytes/amazon-monarch-matcher",
  "saurabytes/musing",
];

export const MAX_REPOS = 12;
export const MAX_PRS_PER_SECTION = 20;
export const MAX_CHECK_FETCHES = 20;

const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export function parseWatchedRepos(text: string): { repos: string[]; errors: string[] } {
  const repos: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[,\n]/)) {
    const entry = raw.trim();
    if (!entry) continue;
    if (!REPO_PATTERN.test(entry)) {
      errors.push(`"${entry}" is not owner/repo.`);
      continue;
    }
    const key = entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    repos.push(entry);
  }
  if (repos.length > MAX_REPOS) {
    errors.push(`Only the first ${MAX_REPOS} repos are watched.`);
    repos.length = MAX_REPOS;
  }
  return { repos, errors };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseTime(value: unknown): number {
  const ms = Date.parse(asString(value));
  return Number.isFinite(ms) ? ms : 0;
}

/** "https://api.github.com/repos/owner/name" -> "owner/name" */
export function repoFromApiUrl(url: string): string {
  const match = /\/repos\/([^/]+\/[^/]+)$/.exec(url);
  return match ? match[1] : "";
}

export function parseSearchPrs(json: unknown): SearchPr[] {
  const items = asRecord(json).items;
  if (!Array.isArray(items)) return [];
  const out: SearchPr[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    const repo = repoFromApiUrl(asString(item.repository_url));
    const number = asNumber(item.number);
    if (!repo || number <= 0) continue;
    out.push({
      repo,
      number,
      title: asString(item.title) || "(untitled)",
      url: asString(item.html_url),
      author: asString(asRecord(item.user).login),
      updatedAt: parseTime(item.updated_at),
      draft: item.draft === true,
    });
  }
  return out;
}

/** Map of "owner/repo#number" -> head sha / draft / requested reviewers. */
export function parsePullsList(json: unknown, repo: string): Map<string, PullInfo> {
  const out = new Map<string, PullInfo>();
  if (!Array.isArray(json)) return out;
  for (const raw of json) {
    const pull = asRecord(raw);
    const number = asNumber(pull.number);
    if (number <= 0) continue;
    const head = asRecord(pull.head);
    const reviewersRaw = pull.requested_reviewers;
    const reviewers = Array.isArray(reviewersRaw)
      ? reviewersRaw.map((entry) => asString(asRecord(entry).login)).filter(Boolean)
      : [];
    out.set(`${repo}#${number}`, {
      headSha: asString(head.sha) || null,
      draft: pull.draft === true,
      reviewers,
    });
  }
  return out;
}

export function parsePullDetail(json: unknown): PullInfo {
  const pull = asRecord(json);
  const head = asRecord(pull.head);
  const reviewersRaw = pull.requested_reviewers;
  return {
    headSha: asString(head.sha) || null,
    draft: pull.draft === true,
    reviewers: Array.isArray(reviewersRaw)
      ? reviewersRaw.map((entry) => asString(asRecord(entry).login)).filter(Boolean)
      : [],
  };
}

const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

export function rollupChecks(json: unknown): CheckState {
  const runs = asRecord(json).check_runs;
  if (!Array.isArray(runs) || runs.length === 0) return "none";
  let sawPassing = false;
  let sawPending = false;
  for (const raw of runs) {
    const run = asRecord(raw);
    const status = asString(run.status);
    const conclusion = asString(run.conclusion);
    if (status !== "completed") {
      sawPending = true;
      continue;
    }
    if (FAILING_CONCLUSIONS.has(conclusion)) return "failing";
    if (PASSING_CONCLUSIONS.has(conclusion)) sawPassing = true;
    else sawPending = true;
  }
  if (sawPending) return "pending";
  return sawPassing ? "passing" : "none";
}

const CHECK_ORDER: Record<CheckState, number> = { failing: 0, pending: 1, passing: 2, none: 3 };

export function sortPrs(prs: PrView[]): PrView[] {
  return [...prs].sort((a, b) => {
    const byChecks = CHECK_ORDER[a.checks] - CHECK_ORDER[b.checks];
    if (byChecks !== 0) return byChecks;
    return b.updatedAt - a.updatedAt;
  });
}

/**
 * Merge search membership (mine / review-requested) with per-repo pull
 * data (head sha, draft, reviewers). PRs whose head sha is still unknown
 * are returned in `needsDetail` so the engine can fetch PR details.
 */
export function mergePrs(
  mine: SearchPr[],
  review: SearchPr[],
  pulls: Map<string, PullInfo>,
): { mine: PrView[]; review: PrView[]; needsDetail: { repo: string; number: number }[] } {
  const needsDetail: { repo: string; number: number }[] = [];
  const seenDetail = new Set<string>();

  const build = (items: SearchPr[], kind: "mine" | "review"): PrView[] =>
    items.slice(0, MAX_PRS_PER_SECTION).map((item) => {
      const key = `${item.repo}#${item.number}`;
      const info = pulls.get(key);
      if (!info?.headSha && !seenDetail.has(key)) {
        seenDetail.add(key);
        needsDetail.push({ repo: item.repo, number: item.number });
      }
      return {
        repo: item.repo,
        number: item.number,
        title: item.title,
        url: item.url,
        author: item.author,
        updatedAt: item.updatedAt,
        checks: "none" as CheckState,
        draft: info?.draft ?? item.draft,
        mine: kind === "mine",
        reviewRequested: kind === "review",
        headSha: info?.headSha ?? null,
      };
    });

  return { mine: build(mine, "mine"), review: build(review, "review"), needsDetail };
}

export function formatAge(updatedAt: number, now: number): string {
  if (!updatedAt) return "";
  const diff = Math.max(0, now - updatedAt);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  const months = Math.floor(days / 30);
  return `${Math.max(1, months)}mo`;
}

export function formatClock(ms: number): string {
  if (!ms) return "";
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export interface ApiError {
  kind: "auth" | "rate" | "forbidden" | "http";
  message: string;
  resetAt: number | null;
}

function headerValue(headers: Record<string, string>, name: string): string {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return "";
}

export function classifyError(status: number, headers: Record<string, string>): ApiError {
  if (status === 401) {
    return { kind: "auth", message: "GitHub rejected the token (401). Check the PAT and save it again.", resetAt: null };
  }
  if (status === 403 || status === 429) {
    const remaining = headerValue(headers, "x-ratelimit-remaining");
    const resetRaw = headerValue(headers, "x-ratelimit-reset");
    const resetSeconds = Number.parseInt(resetRaw, 10);
    const resetAt = Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 : null;
    if (remaining === "0" || status === 429) {
      return {
        kind: "rate",
        message: resetAt ? `GitHub rate limit hit. Resets at ${formatClock(resetAt)}.` : "GitHub rate limit hit.",
        resetAt,
      };
    }
    return {
      kind: "forbidden",
      message: "GitHub refused the request (403). The PAT may lack read access to these repos.",
      resetAt,
    };
  }
  return { kind: "http", message: `GitHub answered ${status}.`, resetAt: null };
}

export function searchUrl(query: string): string {
  return `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=30&sort=updated&order=desc`;
}

export function pullsUrl(repo: string): string {
  return `https://api.github.com/repos/${repo}/pulls?state=open&per_page=50`;
}

export function pullDetailUrl(repo: string, number: number): string {
  return `https://api.github.com/repos/${repo}/pulls/${number}`;
}

export function checkRunsUrl(repo: string, sha: string): string {
  return `https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=100`;
}

export const USER_URL = "https://api.github.com/user";
