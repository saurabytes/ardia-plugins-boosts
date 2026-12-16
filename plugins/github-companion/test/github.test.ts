import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyError,
  formatAge,
  formatClock,
  mergePrs,
  parsePullsList,
  parseSearchPrs,
  parseWatchedRepos,
  repoFromApiUrl,
  rollupChecks,
  sortPrs,
  type PrView,
} from "../src/github.ts";

const searchFixture = {
  total_count: 2,
  items: [
    {
      number: 45,
      title: "Fix Escape handling in dialogs",
      html_url: "https://github.com/saurabytes/nri/pull/45",
      repository_url: "https://api.github.com/repos/saurabytes/nri",
      user: { login: "saurabytes" },
      updated_at: "2026-12-15T21:58:00Z",
      draft: false,
    },
    {
      number: 12,
      title: "WIP: matcher settings polish",
      html_url: "https://github.com/saurabytes/amazon-monarch-matcher/pull/12",
      repository_url: "https://api.github.com/repos/saurabytes/amazon-monarch-matcher",
      user: { login: "saurabytes" },
      updated_at: "2026-12-16T05:30:00Z",
      draft: true,
    },
    { number: 0, title: "broken", repository_url: "not-a-url" },
  ],
};

const pullsFixture = [
  {
    number: 45,
    draft: false,
    head: { sha: "abc123" },
    requested_reviewers: [{ login: "reviewer-one" }],
  },
  {
    number: 46,
    draft: true,
    head: { sha: "def456" },
    requested_reviewers: [],
  },
];

test("parseSearchPrs maps items and drops malformed rows", () => {
  const prs = parseSearchPrs(searchFixture);
  assert.equal(prs.length, 2);
  assert.equal(prs[0].repo, "saurabytes/nri");
  assert.equal(prs[0].number, 45);
  assert.equal(prs[0].author, "saurabytes");
  assert.equal(prs[0].draft, false);
  assert.equal(prs[0].updatedAt, Date.parse("2026-12-15T21:58:00Z"));
  assert.equal(prs[1].draft, true);
});

test("repoFromApiUrl extracts owner/repo", () => {
  assert.equal(repoFromApiUrl("https://api.github.com/repos/saurabytes/musing"), "saurabytes/musing");
  assert.equal(repoFromApiUrl("https://example.com/nope"), "");
});

test("parsePullsList keys by repo#number with sha and reviewers", () => {
  const map = parsePullsList(pullsFixture, "saurabytes/nri");
  assert.equal(map.get("saurabytes/nri#45")?.headSha, "abc123");
  assert.deepEqual(map.get("saurabytes/nri#45")?.reviewers, ["reviewer-one"]);
  assert.equal(map.get("saurabytes/nri#46")?.draft, true);
  assert.equal(map.size, 2);
});

test("rollupChecks: passing, failing, pending, none", () => {
  const run = (status: string, conclusion: string | null) => ({ status, conclusion });
  assert.equal(rollupChecks({ check_runs: [run("completed", "success"), run("completed", "skipped")] }), "passing");
  assert.equal(rollupChecks({ check_runs: [run("completed", "success"), run("completed", "failure")] }), "failing");
  assert.equal(rollupChecks({ check_runs: [run("completed", "timed_out")] }), "failing");
  assert.equal(rollupChecks({ check_runs: [run("completed", "success"), run("in_progress", null)] }), "pending");
  assert.equal(rollupChecks({ check_runs: [run("queued", null)] }), "pending");
  assert.equal(rollupChecks({ check_runs: [] }), "none");
  assert.equal(rollupChecks({}), "none");
  // Failure beats pending.
  assert.equal(rollupChecks({ check_runs: [run("in_progress", null), run("completed", "cancelled")] }), "failing");
});

test("mergePrs enriches from pulls and flags missing shas", () => {
  const mine = parseSearchPrs(searchFixture);
  const pulls = parsePullsList(pullsFixture, "saurabytes/nri");
  const merged = mergePrs(mine, [], pulls);
  assert.equal(merged.mine.length, 2);
  assert.equal(merged.mine[0].headSha, "abc123");
  assert.equal(merged.mine[0].mine, true);
  assert.equal(merged.mine[1].headSha, null);
  assert.deepEqual(merged.needsDetail, [{ repo: "saurabytes/amazon-monarch-matcher", number: 12 }]);
});

test("sortPrs puts failing first, then newest", () => {
  const base: PrView = {
    repo: "a/b",
    number: 1,
    title: "t",
    url: "",
    author: "x",
    updatedAt: 1000,
    checks: "passing",
    draft: false,
    mine: true,
    reviewRequested: false,
    headSha: null,
  };
  const sorted = sortPrs([
    { ...base, number: 1, checks: "passing", updatedAt: 3000 },
    { ...base, number: 2, checks: "failing", updatedAt: 1000 },
    { ...base, number: 3, checks: "pending", updatedAt: 2000 },
    { ...base, number: 4, checks: "passing", updatedAt: 4000 },
  ]);
  assert.deepEqual(sorted.map((pr) => pr.number), [2, 3, 4, 1]);
});

test("parseWatchedRepos validates, dedupes, and caps", () => {
  const parsed = parseWatchedRepos("saurabytes/design-system, saurabytes/musing\nsaurabytes/design-system, not a repo, owner/");
  assert.deepEqual(parsed.repos, ["saurabytes/design-system", "saurabytes/musing"]);
  assert.equal(parsed.errors.length, 2);

  const many = Array.from({ length: 15 }, (_, i) => `o/r${i}`).join(",");
  const capped = parseWatchedRepos(many);
  assert.equal(capped.repos.length, 12);
  assert.equal(capped.errors.length, 1);
});

test("formatAge covers minute/hour/day/week/month boundaries", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  assert.equal(formatAge(now - 30_000, now), "now");
  assert.equal(formatAge(now - 5 * 60_000, now), "5m");
  assert.equal(formatAge(now - 3 * 3_600_000, now), "3h");
  assert.equal(formatAge(now - 2 * 86_400_000, now), "2d");
  assert.equal(formatAge(now - 14 * 86_400_000, now), "2w");
  assert.equal(formatAge(now - 60 * 86_400_000, now), "2mo");
  assert.equal(formatAge(0, now), "");
});

test("classifyError distinguishes auth, rate limit, and forbidden", () => {
  assert.equal(classifyError(401, {}).kind, "auth");
  const rate = classifyError(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797400000" });
  assert.equal(rate.kind, "rate");
  assert.equal(rate.resetAt, 1797400000000);
  assert.match(rate.message, /rate limit/i);
  assert.equal(classifyError(403, { "X-RateLimit-Remaining": "4999" }).kind, "forbidden");
  assert.equal(classifyError(500, {}).kind, "http");
  assert.match(formatClock(Date.parse("2026-12-16T09:05:00")), /09:05/);
});
