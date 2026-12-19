import assert from "node:assert/strict";
import test from "node:test";
import { createEngine, type FetchResult, type Host } from "../src/engine.ts";

function json(status: number, value: unknown, headers: Record<string, string> = {}): FetchResult {
  return { status, headers, body: JSON.stringify(value) };
}

const searchMine = {
  items: [
    {
      number: 45,
      title: "Fix Escape handling",
      html_url: "https://github.com/saurabytes/nri/pull/45",
      repository_url: "https://api.github.com/repos/saurabytes/nri",
      user: { login: "saurabytes" },
      updated_at: "2026-12-16T05:00:00Z",
      draft: false,
    },
  ],
};

const searchReview = {
  items: [
    {
      number: 7,
      title: "Add sequence-of-risk chart",
      html_url: "https://github.com/saurabytes/monarch/pull/7",
      repository_url: "https://api.github.com/repos/saurabytes/monarch",
      user: { login: "teammate" },
      updated_at: "2026-12-16T04:00:00Z",
      draft: false,
    },
  ],
};

function fakeHost(overrides: Partial<Host> = {}) {
  const secrets = new Map<string, string>();
  const storage = new Map<string, unknown>();
  const docks = new Map<number, unknown>();
  const opened: string[] = [];
  const calls: string[] = [];
  let nextHandle = 1;

  const host: Host = {
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith("/user")) return json(200, { login: "saurabytes" });
      if (url.includes("author%3Asaurabytes") || url.includes("author:saurabytes")) return json(200, searchMine);
      if (url.includes("review-requested")) return json(200, searchReview);
      if (url.includes("/repos/saurabytes/nri/pulls?")) {
        return json(200, [{ number: 45, draft: false, head: { sha: "sha45" }, requested_reviewers: [] }]);
      }
      if (url.includes("/repos/saurabytes/monarch/pulls/7")) {
        return json(200, { number: 7, draft: false, head: { sha: "sha7" }, requested_reviewers: [{ login: "saurabytes" }] });
      }
      if (url.includes("/pulls?")) return json(200, []);
      if (url.includes("/commits/sha45/check-runs")) {
        return json(200, { check_runs: [{ status: "completed", conclusion: "success" }] });
      }
      if (url.includes("/commits/sha7/check-runs")) {
        return json(200, { check_runs: [{ status: "completed", conclusion: "failure" }] });
      }
      return json(404, { message: "not found" });
    },
    secretGet: async (key) => secrets.get(key) ?? null,
    secretSet: async (key, value) => {
      secrets.set(key, value);
    },
    secretRemove: async (key) => {
      secrets.delete(key);
    },
    storageGet: async (key) => storage.get(key) ?? null,
    storageSet: async (key, value) => {
      storage.set(key, value);
    },
    registerDock: async (options) => {
      docks.set(nextHandle, options);
      return nextHandle++;
    },
    unregisterMount: async (handle) => docks.delete(handle),
    openTab: async (url) => {
      opened.push(url);
    },
    notify: async () => {},
    ...overrides,
  };
  return { host, secrets, storage, docks, opened, calls };
}

test("init without a token shows the add-token state and keeps the dock closed", async (t) => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  t.after(() => engine.stop());
  await engine.init();
  const snap = engine.snapshot();
  assert.equal(snap.tokenPresent, false);
  assert.match(snap.error ?? "", /token/i);
  assert.equal(fake.docks.size, 0);
});

test("refresh loads mine + review PRs with check rollups", async (t) => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  t.after(() => engine.stop());
  await engine.init();
  await engine.setToken("github_pat_test");
  await engine.setRepos("saurabytes/nri");
  const snap = engine.snapshot();
  assert.equal(snap.login, "saurabytes");
  assert.equal(snap.error, null);
  assert.equal(snap.mine.length, 1);
  assert.equal(snap.mine[0].repo, "saurabytes/nri");
  assert.equal(snap.mine[0].checks, "passing");
  assert.equal(snap.review.length, 1);
  assert.equal(snap.review[0].repo, "saurabytes/monarch");
  assert.equal(snap.review[0].checks, "failing");
  assert.ok(snap.lastUpdatedAt > 0);
  // Detail call happened for the unwatched-repo review PR.
  assert.ok(fake.calls.some((url) => url.includes("/repos/saurabytes/monarch/pulls/7")));
});

test("401 surfaces an auth error and keeps the token state", async (t) => {
  const fake = fakeHost({
    fetch: async () => json(401, { message: "Bad credentials" }),
  });
  const engine = createEngine(fake.host);
  t.after(() => engine.stop());
  await engine.init();
  await engine.setToken("bad-token");
  const snap = engine.snapshot();
  assert.equal(snap.tokenPresent, true);
  assert.match(snap.error ?? "", /401/);
});

test("rate limit surfaces the reset time", async (t) => {
  const fake = fakeHost({
    fetch: async () => json(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797400000" }),
  });
  const engine = createEngine(fake.host);
  t.after(() => engine.stop());
  await engine.init();
  await engine.setToken("github_pat_test");
  assert.match(engine.snapshot().error ?? "", /rate limit/i);
});

test("setRepos persists, validates, and clearToken wipes data", async (t) => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  t.after(() => engine.stop());
  await engine.init();
  await engine.setToken("github_pat_test");

  const result = await engine.setRepos("saurabytes/nri, bogus entry");
  assert.deepEqual(result.repos, ["saurabytes/nri"]);
  assert.equal(result.errors.length, 1);
  assert.deepEqual(engine.snapshot().repos, ["saurabytes/nri"]);
  assert.deepEqual(fake.storage.get("github-companion.settings.v1"), { repos: ["saurabytes/nri"] });

  const empty = await engine.setRepos("nope");
  assert.deepEqual(empty.repos, ["saurabytes/nri"]);

  await engine.clearToken();
  const snap = engine.snapshot();
  assert.equal(snap.tokenPresent, false);
  assert.equal(snap.mine.length, 0);
  assert.equal(fake.secrets.size, 0);
});

test("panel toggles through the runtime dock", async (t) => {
  const fake = fakeHost();
  const engine = createEngine(fake.host);
  t.after(() => engine.stop());
  await engine.init();
  assert.equal(fake.docks.size, 0);
  assert.equal(await engine.togglePanel(), true);
  assert.equal(fake.docks.size, 1);
  assert.equal(engine.panelOpens(), 1);
  assert.equal(await engine.togglePanel(), false);
  assert.equal(fake.docks.size, 0);
  assert.equal(await engine.togglePanel(), true);
  assert.equal(fake.docks.size, 1);
  assert.equal(engine.panelOpens(), 2);
});
