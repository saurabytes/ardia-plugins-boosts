// GitHub Companion engine: fetch orchestration over an injected host.
// The real host binds ardia/net fetch, ardia/secrets, ardia/storage,
// ardia/chrome, and ardia/tabs; tests drive a fake host with canned
// responses. The token lives only in the keychain (host secrets) and in
// memory during a refresh — never in storage or logs.

import {
  DEFAULT_REPOS,
  MAX_CHECK_FETCHES,
  USER_URL,
  checkRunsUrl,
  classifyError,
  mergePrs,
  parsePullDetail,
  parsePullsList,
  parseSearchPrs,
  parseWatchedRepos,
  pullDetailUrl,
  pullsUrl,
  rollupChecks,
  searchUrl,
  sortPrs,
  type PrView,
  type PullInfo,
} from "./github.ts";

export interface FetchResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface Host {
  fetch(url: string, headers: Record<string, string>): Promise<FetchResult>;
  secretGet(key: string): Promise<string | null>;
  secretSet(key: string, value: string): Promise<void>;
  secretRemove(key: string): Promise<void>;
  storageGet(key: string): Promise<unknown>;
  storageSet(key: string, value: unknown): Promise<void>;
  registerDock(options: { id: string; title: string; edge: string; view: string }): Promise<number>;
  unregisterMount(handle: number): Promise<boolean>;
  openTab(url: string): Promise<void>;
  notify(title: string, body: string): Promise<void>;
}

export interface Snapshot {
  tokenPresent: boolean;
  login: string;
  repos: string[];
  mine: PrView[];
  review: PrView[];
  lastUpdatedAt: number;
  loading: boolean;
  error: string | null;
  problems: string[];
}

const TOKEN_KEY = "github-token";
const SETTINGS_KEY = "github-companion.settings.v1";
export const POLL_MS = 5 * 60 * 1000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export function createEngine(host: Host) {
  let tokenPresent = false;
  let login = "";
  let repos: string[] = [...DEFAULT_REPOS];
  let mine: PrView[] = [];
  let review: PrView[] = [];
  let lastUpdatedAt = 0;
  let loading = false;
  let error: string | null = null;
  let problems: string[] = [];
  let panelHandle: number | null = null;
  let panelOpens = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let refreshing: Promise<void> | null = null;

  function snapshot(): Snapshot {
    return {
      tokenPresent,
      login,
      repos: [...repos],
      mine: [...mine],
      review: [...review],
      lastUpdatedAt,
      loading,
      error,
      problems: [...problems],
    };
  }

  async function openPanel(): Promise<boolean> {
    if (panelHandle !== null) return true;
    try {
      panelHandle = await host.registerDock({
        id: "github-companion.dock",
        title: "GitHub Companion",
        edge: "right",
        view: "src/panel.tsx",
      });
      panelOpens += 1;
      return true;
    } catch {
      panelHandle = null;
      return false;
    }
  }

  async function closePanel(): Promise<boolean> {
    if (panelHandle === null) return true;
    const handle = panelHandle;
    panelHandle = null;
    try {
      return await host.unregisterMount(handle);
    } catch {
      return false;
    }
  }

  async function togglePanel(): Promise<boolean> {
    if (panelHandle !== null) {
      await closePanel();
      return false;
    }
    return openPanel();
  }

  async function api(url: string, token: string): Promise<{ ok: true; json: unknown } | { ok: false; message: string }> {
    let result: FetchResult;
    try {
      result = await host.fetch(url, {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      });
    } catch (fetchError) {
      return { ok: false, message: `Network error: ${errorText(fetchError)}` };
    }
    if (result.status >= 200 && result.status < 300) {
      return { ok: true, json: parseJson(result.body) };
    }
    return { ok: false, message: classifyError(result.status, result.headers).message };
  }

  async function doRefresh(): Promise<void> {
    loading = true;
    error = null;
    try {
      const token = await host.secretGet(TOKEN_KEY);
      tokenPresent = Boolean(token);
      if (!token) {
        mine = [];
        review = [];
        error = "Add a GitHub token below to load your pull requests.";
        return;
      }

      if (!login) {
        const user = await api(USER_URL, token);
        if (!user.ok) {
          error = user.message;
          return;
        }
        const parsed = user.json as { login?: unknown } | null;
        login = typeof parsed?.login === "string" ? parsed.login : "";
        if (!login) {
          error = "GitHub did not return a login for this token.";
          return;
        }
      }

      const [mineSearch, reviewSearch] = await Promise.all([
        api(searchUrl(`author:${login} type:pr state:open`), token),
        api(searchUrl(`review-requested:${login} type:pr state:open`), token),
      ]);
      if (!mineSearch.ok) {
        error = mineSearch.message;
        return;
      }
      if (!reviewSearch.ok) {
        error = reviewSearch.message;
        return;
      }

      // Per-repo pull lists supply head shas (search results don't).
      const pulls = new Map<string, PullInfo>();
      const repoErrors: string[] = [];
      await Promise.all(
        repos.map(async (repo) => {
          const result = await api(pullsUrl(repo), token);
          if (!result.ok) {
            repoErrors.push(`${repo}: ${result.message}`);
            return;
          }
          for (const [key, info] of parsePullsList(result.json, repo)) pulls.set(key, info);
        }),
      );
      problems = repoErrors;

      const merged = mergePrs(parseSearchPrs(mineSearch.json), parseSearchPrs(reviewSearch.json), pulls);

      // PRs outside the watched repos need a detail call for the head sha.
      for (const need of merged.needsDetail.slice(0, MAX_CHECK_FETCHES)) {
        const detail = await api(pullDetailUrl(need.repo, need.number), token);
        if (!detail.ok) continue;
        const info = parsePullDetail(detail.json);
        for (const list of [merged.mine, merged.review]) {
          for (const pr of list) {
            if (pr.repo === need.repo && pr.number === need.number) {
              pr.headSha = info.headSha;
              pr.draft = info.draft;
            }
          }
        }
      }

      // Check-run rollups, budgeted across both sections.
      const checkBudget = new Map<string, PrView>();
      for (const pr of [...merged.mine, ...merged.review]) {
        const key = `${pr.repo}#${pr.number}`;
        if (pr.headSha && !checkBudget.has(key)) checkBudget.set(key, pr);
      }
      const toCheck = [...checkBudget.values()].slice(0, MAX_CHECK_FETCHES);
      await Promise.all(
        toCheck.map(async (pr) => {
          const result = await api(checkRunsUrl(pr.repo, pr.headSha as string), token);
          if (result.ok) {
            const state = rollupChecks(result.json);
            for (const list of [merged.mine, merged.review]) {
              for (const entry of list) {
                if (entry.repo === pr.repo && entry.number === pr.number) entry.checks = state;
              }
            }
          }
        }),
      );

      mine = sortPrs(merged.mine);
      review = sortPrs(merged.review);
      lastUpdatedAt = Date.now();
    } catch (refreshError) {
      error = errorText(refreshError);
    } finally {
      loading = false;
    }
  }

  function refresh(): Promise<void> {
    if (refreshing) return refreshing;
    refreshing = doRefresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function setToken(token: string): Promise<void> {
    const trimmed = token.trim();
    if (!trimmed) throw new Error("Paste a token first.");
    await host.secretSet(TOKEN_KEY, trimmed);
    tokenPresent = true;
    login = "";
    await refresh();
  }

  async function clearToken(): Promise<void> {
    await host.secretRemove(TOKEN_KEY);
    tokenPresent = false;
    login = "";
    mine = [];
    review = [];
    error = "Token removed. Add a GitHub token below to load your pull requests.";
  }

  async function setRepos(text: string): Promise<{ repos: string[]; errors: string[] }> {
    const parsed = parseWatchedRepos(text);
    if (parsed.repos.length === 0) {
      return { repos, errors: [...parsed.errors, "Keep at least one owner/repo."] };
    }
    repos = parsed.repos;
    await host.storageSet(SETTINGS_KEY, { repos });
    await refresh();
    return { repos, errors: parsed.errors };
  }

  async function openPr(url: string): Promise<void> {
    if (!url) return;
    await host.openTab(url);
  }

  async function init(): Promise<{ problems: string[] }> {
    const initProblems: string[] = [];
    try {
      const settings = (await host.storageGet(SETTINGS_KEY)) as { repos?: unknown } | null;
      if (settings && Array.isArray(settings.repos)) {
        const parsed = parseWatchedRepos(settings.repos.filter((entry) => typeof entry === "string").join(","));
        if (parsed.repos.length > 0) repos = parsed.repos;
      }
    } catch (settingsError) {
      initProblems.push(`Settings could not be read: ${errorText(settingsError)}`);
    }
    try {
      tokenPresent = Boolean(await host.secretGet(TOKEN_KEY));
    } catch (secretError) {
      initProblems.push(`Keychain could not be read: ${errorText(secretError)}`);
    }
    if (!(await openPanel())) {
      initProblems.push("The GitHub Companion dock could not be registered.");
    }
    problems = initProblems;
    if (tokenPresent) void refresh();
    else error = "Add a GitHub token below to load your pull requests.";
    pollTimer = setInterval(() => {
      if (tokenPresent) void refresh();
    }, POLL_MS);
    return { problems: initProblems };
  }

  function stop(): void {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  return {
    init,
    stop,
    refresh,
    snapshot,
    setToken,
    clearToken,
    setRepos,
    openPr,
    openPanel,
    closePanel,
    togglePanel,
    panelOpens: () => panelOpens,
  };
}

export type Engine = ReturnType<typeof createEngine>;
