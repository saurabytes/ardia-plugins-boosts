// GitHub Companion dock: PR state at a glance. Reads engine snapshots on
// a light poll; all data work (fetch, token, settings) goes through the
// engine. The token draft is cleared the moment it is saved and is never
// rendered back.

import type { ViewContext } from "ardia/ui";
import { Favicon, LiquidGlass, TextInput } from "ardia/widgets";
import { formatAge, formatClock, type CheckState, type PrView } from "./github.ts";
import { engine } from "./instance.ts";

type Status = { text: string; kind: "ok" | "error" | "info" };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Btn(props: { label: string; onClick: () => void; primary?: boolean; danger?: boolean; quiet?: boolean }) {
  const base = "px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap";
  const tone = props.primary
    ? "bg-accent text-accent-foreground border-accent"
    : props.danger
      ? "bg-transparent text-danger border-transparent hover:bg-surface-hover"
      : props.quiet
        ? "bg-transparent text-muted border-transparent hover:bg-surface-hover hover:text-foreground"
        : "bg-surface text-foreground border-border hover:bg-surface-hover";
  return (
    <div class={`${base} ${tone}`} onClick={props.onClick}>
      {props.label}
    </div>
  );
}

function SectionTitle(props: { title: string; hint?: string }) {
  return (
    <div class="flex flex-row items-baseline gap-2 px-0.5 w-full">
      <div class="text-xs font-semibold text-muted uppercase whitespace-nowrap">{props.title}</div>
      {props.hint ? <div class="text-xs text-muted truncate">{props.hint}</div> : null}
    </div>
  );
}

function Card(props: { children?: unknown }) {
  return <div class="flex flex-col gap-2.5 rounded-xl border border-border bg-surface px-3 py-3">{props.children as never}</div>;
}

function Badge(props: { label: string }) {
  return <div class="px-1.5 py-0.5 rounded-full bg-background border border-border text-muted text-xs whitespace-nowrap">{props.label}</div>;
}

function checkDotClass(checks: CheckState): string {
  switch (checks) {
    case "passing":
      return "bg-success";
    case "failing":
      return "bg-danger";
    case "pending":
      return "bg-[#e8a33d]";
    default:
      return "bg-muted";
  }
}

function checkLabel(checks: CheckState): string {
  switch (checks) {
    case "passing":
      return "Checks passing";
    case "failing":
      return "Checks failing";
    case "pending":
      return "Checks running";
    default:
      return "No checks";
  }
}

function PrRow(props: { pr: PrView; now: number }) {
  const pr = props.pr;
  return (
    <div
      class="flex flex-row items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 cursor-pointer hover:bg-surface-hover"
      onClick={() => void engine.openPr(pr.url)}
    >
      <div class={`size-2.5 rounded-full shrink-0 ${checkDotClass(pr.checks)}`} />
      <div class="flex flex-col flex-1 min-w-0 gap-0.5">
        <div class="text-sm font-medium w-full truncate">{pr.title}</div>
        <div class="text-xs text-muted w-full truncate">
          {pr.repo}#{pr.number} · {pr.author} · {checkLabel(pr.checks)}
        </div>
      </div>
      {pr.draft ? <Badge label="Draft" /> : null}
      <div class="text-xs text-muted shrink-0">{formatAge(pr.updatedAt, props.now)}</div>
    </div>
  );
}

export default function GitHubCompanionPanel(_props: {}, cx: ViewContext<{}>) {
  const [snap, setSnap] = cx.useState(() => engine.snapshot());
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const [tokenDraft, setTokenDraft] = cx.useState<string>("");
  const [reposDraft, setReposDraft] = cx.useState<string>("");
  const wired = cx.useRef<boolean>(false);
  const statusTimer = cx.useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = (text: string, kind: Status["kind"] = "ok") => {
    setStatus({ text, kind });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus({ text: "", kind: "info" }), kind === "error" ? 9000 : 5000);
  };

  if (!wired.current) {
    wired.current = true;
    setReposDraft(engine.snapshot().repos.join(", "));
    setInterval(() => {
      setSnap(engine.snapshot());
    }, 2000);
  }

  const now = Date.now();
  const failingCount = [...snap.mine, ...snap.review].filter((pr) => pr.checks === "failing").length;

  const saveToken = (value: string) => {
    void engine
      .setToken(value)
      .then(() => {
        setTokenDraft("");
        setSnap(engine.snapshot());
        const current = engine.snapshot();
        if (current.error) say(current.error, "error");
        else say(`Token saved — signed in as ${current.login}.`);
      })
      .catch((error) => say(errorText(error), "error"));
  };

  const saveRepos = (value: string) => {
    void engine
      .setRepos(value)
      .then((result) => {
        setReposDraft(result.repos.join(", "));
        setSnap(engine.snapshot());
        if (result.errors.length > 0) say(result.errors[0], "error");
        else say("Watched repos updated.");
      })
      .catch((error) => say(errorText(error), "error"));
  };

  return (
    <div class="flex flex-col h-full bg-background text-foreground">
      <div class="relative shrink-0">
        <LiquidGlass radius={0} />
        <div class="relative flex flex-col gap-2 px-3 py-3 border-b border-border">
          <div class="flex flex-row items-center gap-2">
            <div class="flex flex-col flex-1 min-w-0">
              <div class="text-base font-semibold w-full">GitHub Companion</div>
              <div class="text-xs text-muted w-full truncate">
                {snap.tokenPresent
                  ? snap.login
                    ? `${snap.login} · ${snap.mine.length} mine · ${snap.review.length} to review${failingCount > 0 ? ` · ${failingCount} failing` : ""}`
                    : "Token saved · loading…"
                  : "No token yet"}
              </div>
            </div>
            <Btn
              label={snap.loading ? "Refreshing…" : "Refresh"}
              primary
              onClick={() => {
                void engine.refresh().then(() => setSnap(engine.snapshot()));
              }}
            />
            <Btn label="Close" onClick={() => void engine.closePanel()} />
          </div>
          <div class="text-xs text-muted w-full">
            {snap.lastUpdatedAt
              ? `Updated ${formatClock(snap.lastUpdatedAt)} · refreshes every 5 minutes · reopen with ⇧⌘G`
              : "Reopen with ⇧⌘G or “GitHub Companion: Toggle Panel”."}
          </div>
          {snap.error ? (
            <div class="flex flex-row items-center gap-2">
              <div class="size-2 rounded-full bg-danger shrink-0" />
              <div class="flex-1 min-w-0"><div class="text-xs text-danger">{snap.error}</div></div>
            </div>
          ) : null}
          {status.text ? (
            <div class="flex flex-row items-center gap-2">
              <div class={`size-2 rounded-full shrink-0 ${status.kind === "error" ? "bg-danger" : status.kind === "info" ? "bg-accent" : "bg-success"}`} />
              <div class="flex-1 min-w-0"><div class={`text-xs ${status.kind === "error" ? "text-danger" : "text-muted"}`}>{status.text}</div></div>
            </div>
          ) : null}
        </div>
      </div>

      <div class="flex-1 min-h-0 overflow-y-scroll px-3 py-3 flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <SectionTitle title="My PRs" hint={snap.mine.length > 0 ? "failing first · click to open" : undefined} />
          {snap.mine.length === 0 ? (
            <Card>
              <div class="text-xs text-muted w-full">
                {snap.tokenPresent ? "No open PRs of yours in the watched repos." : "Save a token below and your open PRs will appear here."}
              </div>
            </Card>
          ) : (
            <div class="flex flex-col gap-1.5">
              {snap.mine.map((pr) => (
                <PrRow key={`${pr.repo}#${pr.number}`} pr={pr} now={now} />
              ))}
            </div>
          )}
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Review requested" hint={snap.review.length > 0 ? "waiting on you" : undefined} />
          {snap.review.length === 0 ? (
            <Card>
              <div class="text-xs text-muted w-full">{snap.tokenPresent ? "Nothing is waiting on your review." : "Reviews requested from you will appear here."}</div>
            </Card>
          ) : (
            <div class="flex flex-col gap-1.5">
              {snap.review.map((pr) => (
                <PrRow key={`${pr.repo}#${pr.number}`} pr={pr} now={now} />
              ))}
            </div>
          )}
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Token" hint="stored in your keychain" />
          <Card>
            {snap.tokenPresent ? (
              <div class="flex flex-row items-center gap-2">
                <div class="size-2 rounded-full bg-success shrink-0" />
                <div class="flex-1 min-w-0"><div class="text-xs">{`Token saved${snap.login ? ` · ${snap.login}` : ""}. Paste a new one to replace it.`}</div></div>
                <Btn
                  label="Remove"
                  danger
                  onClick={() => {
                    void engine.clearToken().then(() => {
                      setSnap(engine.snapshot());
                      say("Token removed from the keychain.");
                    });
                  }}
                />
              </div>
            ) : (
              <div class="text-xs text-muted w-full">
                Create a fine-grained personal access token with read-only Pull requests, Checks, and Contents access, then paste it here. It is stored in the macOS keychain, never in files.
              </div>
            )}
            <TextInput
              value={tokenDraft}
              placeholder="github_pat_… — Enter to save"
              onChange={(value: string) => setTokenDraft(value)}
              onSubmit={(value: string) => saveToken(value)}
            />
            <div class="flex flex-row">
              <Btn label="Save token" primary onClick={() => saveToken(tokenDraft)} />
            </div>
          </Card>
        </div>

        <div class="flex flex-col gap-2">
          <SectionTitle title="Watched repos" hint="comma-separated owner/repo" />
          <Card>
            <div class="flex flex-col gap-1.5">
              {snap.repos.map((repo) => (
                <div key={repo} class="flex flex-row items-center gap-2">
                  <Favicon url={`https://github.com/${repo}`} size={14} />
                  <div class="text-xs font-mono truncate flex-1">{repo}</div>
                  <Btn
                    label="Open"
                    quiet
                    onClick={() => void engine.openPr(`https://github.com/${repo}/pulls`)}
                  />
                </div>
              ))}
            </div>
            <TextInput
              value={reposDraft}
              placeholder="owner/repo, owner/repo"
              onChange={(value: string) => setReposDraft(value)}
              onSubmit={(value: string) => saveRepos(value)}
            />
            <div class="flex flex-row">
              <Btn label="Save repos" onClick={() => saveRepos(reposDraft)} />
            </div>
            <div class="text-xs text-muted w-full">
              “My PRs” comes from GitHub search; watched repos supply check status and catch review requests. Checks show the latest run rollup per PR (green passing, red failing, amber running).
            </div>
            {snap.problems.map((problem) => (
              <div key={problem} class="flex flex-row items-center gap-2">
                <div class="size-2 rounded-full bg-danger shrink-0" />
                <div class="flex-1 min-w-0"><div class="text-xs text-danger">{problem}</div></div>
              </div>
            ))}
          </Card>
        </div>
      </div>
    </div>
  );
}
