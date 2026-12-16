// Boosts dock panel: site card, boost library, and the CSS-first editor.
// Boosts are plain files on disk (boost.json + styles.css + script.js);
// every control here writes through the engine, and external file edits
// flow back in through the folder watch + a light poll.

import type { ViewContext } from "ardia/ui";
import { Favicon, Modal, TextInput } from "ardia/widgets";
import { active, activeChanged, updated } from "ardia/tabs";
import { message } from "ardia/extensions";
import { readText, writeText } from "ardia/clipboard";
import {
  CSS_PRESETS,
  FONTS,
  LIMITS,
  TINTS,
  applyPreset,
  boostsForUrl,
  declarationProperty,
  fontSizeDeclaration,
  hasPreset,
  hostOf,
  isSubdomainPattern,
  isWebUrl,
  patternHost,
  primaryBoostForUrl,
  removePreset,
  shuffleBoost,
  upsertDeclaration,
  validatePattern,
  validDeclaration,
  withSubdomains,
  type Boost,
  type Rule,
  type TextCase,
} from "./boosts.ts";
import { engine, realHost } from "./instance.ts";
import { TOPIC_PICK_DONE, TOPIC_PICKED } from "./picker.ts";

type TabLike = { id: string; url: string; title: string; favicon?: string | null; loading?: boolean };
type Status = { text: string; kind: "ok" | "error" | "info" };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function Btn(props: {
  label: string;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  active?: boolean;
}) {
  const base = "px-2 py-1 rounded-md border text-xs cursor-pointer whitespace-nowrap";
  const tone = props.primary
    ? "bg-accent text-accent-foreground border-accent"
    : props.danger
      ? "bg-surface text-danger border-border hover:bg-surface-hover"
      : props.active
        ? "bg-accent text-accent-foreground border-accent"
        : "bg-surface text-foreground border-border hover:bg-surface-hover";
  return (
    <div class={`${base} ${tone}`} onClick={props.onClick}>
      {props.label}
    </div>
  );
}

function Section(props: { title: string; hint?: string; children?: unknown }) {
  return (
    <div class="flex flex-col gap-2">
      <div class="flex flex-row items-baseline gap-2">
        <div class="text-xs font-semibold text-foreground">{props.title}</div>
        {props.hint ? <div class="text-xs text-muted truncate">{props.hint}</div> : null}
      </div>
      {props.children as never}
    </div>
  );
}

function Stepper(props: {
  label: string;
  display: string;
  onMinus: () => void;
  onPlus: () => void;
}) {
  return (
    <div class="flex flex-row items-center gap-2">
      <div class="text-xs text-muted w-24">{props.label}</div>
      <Btn label="−" onClick={props.onMinus} />
      <div class="text-xs text-foreground w-12 text-center">{props.display}</div>
      <Btn label="+" onClick={props.onPlus} />
    </div>
  );
}

function Toggle(props: { label: string; on: boolean; onClick: () => void }) {
  return <Btn label={`${props.label}: ${props.on ? "On" : "Off"}`} active={props.on} onClick={props.onClick} />;
}

export default function BoostsPanel(_props: {}, cx: ViewContext<{}>) {
  const [boosts, setBoosts] = cx.useState<Boost[]>([]);
  const [tab, setTab] = cx.useState<TabLike | null>(() => active());
  const [selectedId, setSelectedId] = cx.useState<string>("");
  const [selectedRule, setSelectedRule] = cx.useState<number>(-1);
  const [search, setSearch] = cx.useState<string>("");
  const [status, setStatus] = cx.useState<Status>({ text: "", kind: "info" });
  const [picking, setPicking] = cx.useState<"zap" | "style" | null>(null);
  const [confirmDelete, setConfirmDelete] = cx.useState<boolean>(false);
  const [nameDraft, setNameDraft] = cx.useState<string>("");
  const [patternDraft, setPatternDraft] = cx.useState<string>("");
  const [hexDraft, setHexDraft] = cx.useState<string>("");
  const [declDraft, setDeclDraft] = cx.useState<string>("");
  const [dirDraft, setDirDraft] = cx.useState<string>("");
  const wired = cx.useRef<boolean>(false);
  const boostsJson = cx.useRef<string>("");
  const selectedRef = cx.useRef<string>("");
  const openCountRef = cx.useRef<number>(-1);
  const lastHostRef = cx.useRef<string>("");

  const selected = boosts.find((boost) => boost.id === selectedId) ?? null;
  const tabHost = tab && isWebUrl(tab.url) ? hostOf(tab.url) : "";
  const siteBoosts = tab && isWebUrl(tab.url) ? boostsForUrl(boosts, tab.url) : [];
  const allOff = engine.settings().allOff === true;
  const onCount = boosts.filter((boost) => boost.enabled).length;

  const say = (text: string, kind: Status["kind"] = "ok") => setStatus({ text, kind });

  const syncDrafts = (boost: Boost | null) => {
    setNameDraft(boost?.name ?? "");
    setPatternDraft(boost?.matches[0] ?? "");
    setHexDraft(boost?.tint ?? "");
    setDeclDraft("");
    setSelectedRule(-1);
  };

  const selectBoost = (boost: Boost | null) => {
    selectedRef.current = boost?.id ?? "";
    setSelectedId(boost?.id ?? "");
    syncDrafts(boost);
  };

  const refreshList = (list: Boost[], keepSelection = true) => {
    boostsJson.current = JSON.stringify(list);
    setBoosts(list);
    const currentTab = active();
    setTab(currentTab);
    if (!keepSelection || !list.some((boost) => boost.id === selectedRef.current)) {
      const primary = currentTab && isWebUrl(currentTab.url) ? primaryBoostForUrl(list, currentTab.url) : null;
      selectBoost(primary ?? list[0] ?? null);
    }
  };

  const commit = async (boost: Boost, success?: string) => {
    try {
      const result = await engine.upsert(boost);
      refreshList(engine.list());
      selectedRef.current = result.boost.id;
      setSelectedId(result.boost.id);
      if (result.errors.length > 0) say(result.errors[0], "error");
      else if (success) say(success);
    } catch (error) {
      say(errorText(error), "error");
    }
  };

  const update = (patch: Partial<Boost>, success?: string) => {
    if (!selected) return;
    void commit({ ...selected, ...patch }, success);
  };

  const updateRule = (index: number, rule: Rule, success?: string) => {
    if (!selected) return;
    const rules = selected.rules.map((entry, i) => (i === index ? rule : entry));
    void commit({ ...selected, rules }, success);
  };

  if (!wired.current) {
    wired.current = true;
    void engine
      .refresh()
      .then((list) => refreshList(list, false))
      .catch((error) => say(errorText(error), "error"));
    setDirDraft(engine.dir());
    activeChanged.on((next: TabLike | null) => {
      setTab(next);
      if (next && isWebUrl(next.url)) {
        const primary = primaryBoostForUrl(engine.list(), next.url);
        if (primary) selectBoost(primary);
      }
    });
    updated.on(() => setTab(active()));
    message.on((event: { topic: string; payload: unknown }) => {
      if (event.topic === TOPIC_PICKED) {
        const payload = (event.payload ?? {}) as { mode?: string; candidates?: { selector: string }[] };
        void engine.refresh().then((list) => {
          refreshList(list);
          if (payload.mode === "style") {
            setPicking(null);
            const boost = engine.get(selectedRef.current);
            if (boost && boost.rules.length > 0) setSelectedRule(boost.rules.length - 1);
            say("Rule added — add declarations below to style it.");
          } else {
            say("Element hidden. Click more, or Done in the page bar.");
          }
        });
      }
      if (event.topic === TOPIC_PICK_DONE) {
        setPicking(null);
        void engine.refresh().then((list) => refreshList(list));
      }
    });
    setInterval(() => {
      void engine.refresh().then((list) => {
        if (JSON.stringify(list) !== boostsJson.current) refreshList(list);
        const currentTab = active();
        setTab((previous) => (previous?.url === currentTab?.url && previous?.id === currentTab?.id ? previous : currentTab));
        // Follow the open website: select its boost when the panel (re)opens
        // and whenever the active tab's site changes.
        const host = currentTab && isWebUrl(currentTab.url) ? hostOf(currentTab.url) : "";
        const reopened = engine.panelOpens() !== openCountRef.current;
        if (reopened) openCountRef.current = engine.panelOpens();
        if ((reopened || host !== lastHostRef.current) && host && currentTab) {
          const primary = primaryBoostForUrl(list, currentTab.url);
          if (primary) selectBoost(primary);
        }
        lastHostRef.current = host;
      });
    }, 2000);
  }

  const beginPick = async (mode: "zap" | "style") => {
    if (!selected) return;
    try {
      setPicking(mode);
      await engine.startPick(selected.id, mode);
      say(mode === "zap" ? "Reloading the tab — click elements to hide them." : "Reloading the tab — click an element to style it.", "info");
    } catch (error) {
      setPicking(null);
      say(errorText(error), "error");
    }
  };

  const filtered = boosts.filter((boost) => {
    if (!search.trim()) return true;
    const needle = search.trim().toLowerCase();
    return boost.name.toLowerCase().includes(needle) || boost.matches.some((pattern) => pattern.toLowerCase().includes(needle));
  });

  const rule = selected && selectedRule >= 0 ? selected.rules[selectedRule] ?? null : null;

  const addDeclaration = (declaration: string) => {
    if (!selected || !rule) return;
    if (!validDeclaration(declaration)) {
      say("Declarations look like: background-color: #111 !important", "error");
      return;
    }
    updateRule(selectedRule, { ...rule, declarations: upsertDeclaration(rule.declarations, declaration) });
    setDeclDraft("");
  };

  return (
    <div class="flex flex-col h-full bg-background text-foreground">
      <div class="flex flex-col gap-2 px-3 py-2 border-b border-border">
        <div class="flex flex-row items-center gap-2">
          <div class="text-sm font-semibold flex-1">Boosts</div>
          <div class="text-xs text-muted">
            {onCount} on · {boosts.length}/{LIMITS.MAX_BOOSTS}
          </div>
          <Toggle
            label="All off"
            on={allOff}
            onClick={() => {
              void engine.setAllOff(!allOff).then(() => {
                refreshList(engine.list());
                say(allOff ? "Boosts are back on." : "All Boosts are off. Nothing is injected.");
              });
            }}
          />
          <Btn label="Close" onClick={() => void engine.closePanel()} />
        </div>
        <div class="text-xs text-muted">Close hides this panel; reopen with ⇧⌘B or the Boosts: Toggle Panel command.</div>
        <TextInput value={search} placeholder="Search boosts by name or site…" onChange={(value: string) => setSearch(value)} />
        {status.text ? (
          <div class={status.kind === "error" ? "text-xs text-danger" : "text-xs text-muted"}>{status.text}</div>
        ) : null}
      </div>

      <div class="flex-1 overflow-y-scroll px-3 py-3 flex flex-col gap-4">
        <Section title="This site" hint={tabHost || "open a website to boost it"}>
          <div class="flex flex-col gap-2 rounded-lg border border-border bg-surface px-3 py-2">
            {tab && isWebUrl(tab.url) ? (
              <div class="flex flex-row items-center gap-2">
                <Favicon url={tab.url} favicon={tab.favicon ?? undefined} size={16} />
                <div class="text-xs font-medium truncate flex-1">{tabHost}</div>
              </div>
            ) : (
              <div class="text-xs text-muted">No web page in the active tab.</div>
            )}
            {siteBoosts.length === 0 && tab && isWebUrl(tab.url) ? (
              <div class="flex flex-row">
                <Btn
                  label="Boost this site"
                  primary
                  onClick={() => {
                    void engine
                      .newBoostForUrl(tab.url)
                      .then((boost) => {
                        refreshList(engine.list(), false);
                        selectBoost(boost);
                        say(`Boost created for ${tabHost}. Pick a tint, zap, or write CSS.`);
                      })
                      .catch((error) => say(errorText(error), "error"));
                  }}
                />
              </div>
            ) : null}
            {siteBoosts.map((boost) => (
              <div key={boost.id} class="flex flex-row items-center gap-2">
                <div class={`size-2 rounded-full ${boost.enabled && !allOff ? "bg-success" : "bg-muted"}`} />
                <div class="text-xs truncate flex-1">{boost.name}</div>
                <Btn label="Edit" onClick={() => selectBoost(boost)} />
                <Toggle
                  label="Boost"
                  on={boost.enabled}
                  onClick={() => void commit({ ...boost, enabled: !boost.enabled }, boost.enabled ? "Boost off for this site." : "Boost on.")}
                />
              </div>
            ))}
          </div>
        </Section>

        <Section title="All boosts" hint="stored as files — see Folder below">
          <div class="flex flex-col gap-1">
            {filtered.length === 0 ? (
              <div class="text-xs text-muted">No boosts yet. Boost this site, or import your Arc Boosts below.</div>
            ) : null}
            {filtered.map((boost) => {
              const host = patternHost(boost.matches[0] ?? "").replace(/^\*\./, "");
              const badges = [
                boost.css.trim() ? "CSS" : null,
                boost.js.trim() ? "JS" : null,
                boost.zaps.length > 0 ? `${boost.zaps.length} zaps` : null,
                boost.rules.length > 0 ? `${boost.rules.length} rules` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <div
                  key={boost.id}
                  class={`flex flex-row items-center gap-2 rounded-md border px-2 py-1 cursor-pointer ${
                    boost.id === selectedId ? "bg-surface-hover border-border" : "bg-surface border-border hover:bg-surface-hover"
                  }`}
                  onClick={() => selectBoost(boost)}
                >
                  <Favicon url={`https://${host}`} size={14} />
                  <div class="flex flex-col flex-1 min-w-0">
                    <div class="text-xs font-medium truncate">{boost.name}</div>
                    <div class="text-xs text-muted truncate">
                      {host}
                      {badges ? ` · ${badges}` : ""}
                    </div>
                  </div>
                  <div class={`size-2 rounded-full ${boost.enabled && !allOff ? "bg-success" : "bg-muted"}`} />
                </div>
              );
            })}
          </div>
        </Section>

        {selected ? (
          <Section title="Edit boost" hint={selected.enabled ? "changes apply live" : "turn it on to apply"}>
            <div class="flex flex-col gap-3 rounded-lg border border-border bg-surface px-3 py-3">
              <div class="flex flex-col gap-2">
                <TextInput
                  key={`${selected.id}-name`}
                  value={nameDraft}
                  placeholder="Boost name"
                  onChange={(value: string) => setNameDraft(value)}
                  onSubmit={(value: string) => {
                    const name = value.trim();
                    if (name) update({ name }, "Renamed.");
                  }}
                />
                <TextInput
                  key={`${selected.id}-pattern`}
                  value={patternDraft}
                  placeholder="*://*.example.com/*"
                  onChange={(value: string) => setPatternDraft(value)}
                  onSubmit={(value: string) => {
                    const check = validatePattern(value);
                    if (!check.ok) {
                      say(check.error, "error");
                      return;
                    }
                    update({ matches: [value.trim(), ...selected.matches.slice(1)] }, "Site pattern updated.");
                  }}
                />
                <div class="flex flex-row flex-wrap gap-2">
                  <Toggle
                    label="Subdomains"
                    on={isSubdomainPattern(selected.matches[0] ?? "")}
                    onClick={() =>
                      update(
                        { matches: [withSubdomains(selected.matches[0] ?? "", !isSubdomainPattern(selected.matches[0] ?? "")), ...selected.matches.slice(1)] },
                        "Pattern updated.",
                      )
                    }
                  />
                  <Toggle label="Enabled" on={selected.enabled} onClick={() => update({ enabled: !selected.enabled })} />
                  <Btn
                    label="Reload"
                    onClick={() => {
                      void engine
                        .reloadBoost(selected.id)
                        .then(({ boost, tabs }) => {
                          refreshList(engine.list());
                          selectBoost(boost);
                          say(`Reloaded ${boost.name} from file · ${tabs} tab${tabs === 1 ? "" : "s"} refreshed.`);
                        })
                        .catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn
                    label="Shuffle"
                    onClick={() => {
                      void commit(shuffleBoost(selected, Math.random), "Shuffled — new tint and font.");
                    }}
                  />
                  <Btn
                    label="Duplicate"
                    onClick={() => {
                      void engine
                        .duplicate(selected.id)
                        .then((copy) => {
                          refreshList(engine.list(), false);
                          selectBoost(copy);
                          say("Duplicated.");
                        })
                        .catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn
                    label="Reset edits"
                    onClick={() => {
                      void engine
                        .resetEdits(selected.id)
                        .then((boost) => {
                          refreshList(engine.list());
                          selectBoost(boost);
                          say("Controls reset. Your CSS/JS files were kept.");
                        })
                        .catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn label="Delete" danger onClick={() => setConfirmDelete(true)} />
                </div>
                {selected.matches.length > 1 ? (
                  <div class="text-xs text-muted">+{selected.matches.length - 1} more patterns in boost.json</div>
                ) : null}
              </div>

              <div class="flex flex-col gap-2">
                <div class="text-xs font-semibold">Color</div>
                <div class="flex flex-row flex-wrap gap-2 items-center">
                  {TINTS.map((tint) =>
                    tint.color === null ? (
                      <Btn key={tint.label} label="None" active={selected.tint === null} onClick={() => update({ tint: null })} />
                    ) : (
                      <div
                        key={tint.label}
                        class={`size-6 rounded-full cursor-pointer border bg-[${tint.color}] ${
                          selected.tint === tint.color ? "border-2 border-accent" : "border-border"
                        }`}
                        onClick={() => update({ tint: tint.color })}
                      />
                    ),
                  )}
                </div>
                <div class="flex flex-row gap-2 items-center">
                  <div class="flex-1">
                    <TextInput
                      key={`${selected.id}-hex`}
                      value={hexDraft}
                      placeholder="#f7f1e3"
                      onChange={(value: string) => setHexDraft(value)}
                      onSubmit={(value: string) => {
                        const hex = value.trim().toLowerCase();
                        if (!/^#[0-9a-f]{6}$/.test(hex)) {
                          say("Use a hex color like #f7f1e3.", "error");
                          return;
                        }
                        update({ tint: hex }, "Tint applied.");
                      }}
                    />
                  </div>
                  <Btn
                    label="Reset colors"
                    onClick={() => update({ tint: null, invert: false, hue: 0, brightness: 100, contrast: 100, saturation: 100 }, "Colors reset.")}
                  />
                </div>
                <div class="flex flex-row flex-wrap gap-2">
                  <Toggle label="Auto text" on={selected.autoText} onClick={() => update({ autoText: !selected.autoText })} />
                  <Toggle label="Tint Ardia chrome" on={selected.tintChrome} onClick={() => update({ tintChrome: !selected.tintChrome })} />
                  <Toggle label="Invert lightness" on={selected.invert} onClick={() => update({ invert: !selected.invert })} />
                </div>
                <Stepper
                  label="Hue rotate"
                  display={`${selected.hue}°`}
                  onMinus={() => update({ hue: Math.max(-180, selected.hue - 15) })}
                  onPlus={() => update({ hue: Math.min(180, selected.hue + 15) })}
                />
                <Stepper
                  label="Brightness"
                  display={`${selected.brightness}%`}
                  onMinus={() => update({ brightness: Math.max(50, selected.brightness - 5) })}
                  onPlus={() => update({ brightness: Math.min(150, selected.brightness + 5) })}
                />
                <Stepper
                  label="Contrast"
                  display={`${selected.contrast}%`}
                  onMinus={() => update({ contrast: Math.max(50, selected.contrast - 5) })}
                  onPlus={() => update({ contrast: Math.min(150, selected.contrast + 5) })}
                />
                <Stepper
                  label="Saturation"
                  display={`${selected.saturation}%`}
                  onMinus={() => update({ saturation: Math.max(0, selected.saturation - 5) })}
                  onPlus={() => update({ saturation: Math.min(200, selected.saturation + 5) })}
                />
              </div>

              <div class="flex flex-col gap-2">
                <div class="text-xs font-semibold">Type</div>
                <div class="flex flex-row flex-wrap gap-2">
                  {FONTS.map((font) => (
                    <Btn key={font.id} label={font.label} active={selected.font === font.id} onClick={() => update({ font: font.id })} />
                  ))}
                </div>
                <Stepper
                  label="Size"
                  display={`${selected.scale}%`}
                  onMinus={() => update({ scale: Math.max(90, selected.scale - 5) })}
                  onPlus={() => update({ scale: Math.min(150, selected.scale + 5) })}
                />
                <div class="flex flex-row flex-wrap gap-2">
                  {(
                    [
                      ["none", "Case: site"],
                      ["lowercase", "lowercase"],
                      ["uppercase", "UPPERCASE"],
                      ["capitalize", "Capitalized"],
                    ] as [TextCase, string][]
                  ).map(([value, label]) => (
                    <Btn key={value} label={label} active={selected.textCase === value} onClick={() => update({ textCase: value })} />
                  ))}
                </div>
              </div>

              <div class="flex flex-col gap-2">
                <div class="text-xs font-semibold">Zap & style elements</div>
                <div class="flex flex-row flex-wrap gap-2">
                  <Btn label={picking === "zap" ? "Zapping…" : "Zap element"} primary={picking === "zap"} onClick={() => void beginPick("zap")} />
                  <Btn label={picking === "style" ? "Picking…" : "Style element"} primary={picking === "style"} onClick={() => void beginPick("style")} />
                </div>
                {selected.zaps.length > 0 ? (
                  <div class="flex flex-col gap-1">
                    <div class="text-xs text-muted">Zapped — click Restore to bring an element back</div>
                    {selected.zaps.map((zap, index) => (
                      <div key={`${zap.selector}-${index}`} class="flex flex-row items-center gap-2 rounded-md border border-border px-2 py-1">
                        <div class="text-xs truncate flex-1">{zap.label}</div>
                        {zap.relatedSelector && zap.relatedCount > 1 ? (
                          <Btn
                            label={zap.useRelated ? `All ×${zap.relatedCount}` : `This only`}
                            active={zap.useRelated}
                            onClick={() =>
                              update({
                                zaps: selected.zaps.map((entry, i) => (i === index ? { ...entry, useRelated: !entry.useRelated } : entry)),
                              })
                            }
                          />
                        ) : null}
                        <Btn
                          label="Restore"
                          onClick={() => update({ zaps: selected.zaps.filter((_, i) => i !== index) }, "Element restored.")}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              <div class="flex flex-col gap-2">
                <div class="text-xs font-semibold">CSS rules</div>
                {selected.rules.length === 0 ? (
                  <div class="text-xs text-muted">No rules yet. Use Style element to pick one, then add declarations.</div>
                ) : null}
                {selected.rules.map((entry, index) => (
                  <div
                    key={`${entry.selector}-${index}`}
                    class={`flex flex-row items-center gap-2 rounded-md border px-2 py-1 cursor-pointer ${
                      index === selectedRule ? "bg-surface-hover border-border" : "border-border hover:bg-surface-hover"
                    }`}
                    onClick={() => setSelectedRule(index)}
                  >
                    <div class="text-xs truncate flex-1">{entry.label}</div>
                    <div class="text-xs text-muted">{entry.declarations.length} decl</div>
                  </div>
                ))}
                {rule ? (
                  <div class="flex flex-col gap-2 rounded-md border border-border px-2 py-2">
                    <div class="text-xs text-muted truncate">{rule.selector}</div>
                    {rule.candidates.length > 1 ? (
                      <div class="flex flex-row flex-wrap gap-2">
                        {rule.candidates.map((candidate) => (
                          <Btn
                            key={candidate}
                            label={shortText(candidate, 26)}
                            active={rule.selector === candidate}
                            onClick={() => updateRule(selectedRule, { ...rule, selector: candidate })}
                          />
                        ))}
                      </div>
                    ) : null}
                    {rule.declarations.map((declaration) => (
                      <div key={declaration} class="flex flex-row items-center gap-2">
                        <div class="text-xs truncate flex-1">{declaration}</div>
                        <Btn
                          label="×"
                          onClick={() =>
                            updateRule(selectedRule, {
                              ...rule,
                              declarations: rule.declarations.filter((entry) => entry !== declaration),
                            })
                          }
                        />
                      </div>
                    ))}
                    <div class="flex flex-row flex-wrap gap-2">
                      <Btn label="Hide" onClick={() => addDeclaration("display: none !important;")} />
                      <Btn label="Bold" onClick={() => addDeclaration("font-weight: 700 !important;")} />
                      <Btn label="Text −" onClick={() => addDeclaration(fontSizeDeclaration(rule.declarations, -10))} />
                      <Btn label="Text +" onClick={() => addDeclaration(fontSizeDeclaration(rule.declarations, 10))} />
                      <Btn
                        label="Width 720"
                        onClick={() => {
                          let declarations = upsertDeclaration(rule.declarations, "max-width: 720px !important;");
                          declarations = upsertDeclaration(declarations, "margin-left: auto !important;");
                          declarations = upsertDeclaration(declarations, "margin-right: auto !important;");
                          updateRule(selectedRule, { ...rule, declarations });
                        }}
                      />
                      <Btn label="Rounded" onClick={() => addDeclaration("border-radius: 12px !important;")} />
                      <Btn
                        label="Flat"
                        onClick={() => {
                          let declarations = upsertDeclaration(rule.declarations, "box-shadow: none !important;");
                          declarations = upsertDeclaration(declarations, "border: none !important;");
                          updateRule(selectedRule, { ...rule, declarations });
                        }}
                      />
                      <Btn label="Pad 16" onClick={() => addDeclaration("padding: 16px !important;")} />
                      <Btn label="Text dark" onClick={() => addDeclaration("color: #14181d !important;")} />
                      <Btn label="Text light" onClick={() => addDeclaration("color: #f5f7fa !important;")} />
                      <Btn label="Bg paper" onClick={() => addDeclaration("background-color: #f7f1e3 !important;")} />
                      <Btn label="Bg ink" onClick={() => addDeclaration("background-color: #14181d !important;")} />
                      <Btn label="Bg clear" onClick={() => addDeclaration("background-color: transparent !important;")} />
                    </div>
                    <TextInput
                      value={declDraft}
                      placeholder="Add declaration — e.g. letter-spacing: 0.02em !important"
                      onChange={(value: string) => setDeclDraft(value)}
                      onSubmit={(value: string) => addDeclaration(value)}
                    />
                    <div class="flex flex-row gap-2">
                      <Btn
                        label="Delete rule"
                        danger
                        onClick={() => {
                          update({ rules: selected.rules.filter((_, i) => i !== selectedRule) }, "Rule deleted.");
                          setSelectedRule(-1);
                        }}
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              <div class="flex flex-col gap-2">
                <div class="text-xs font-semibold">Custom CSS · styles.css</div>
                <div class="text-xs text-muted">
                  {selected.css.length} chars · edits in your editor apply live · var(--boost-tint) is available
                </div>
                <div class="flex flex-row flex-wrap gap-2">
                  <Btn
                    label="Edit file"
                    primary
                    onClick={() => {
                      void realHost.openPath(`${engine.boostDir(selected.id)}/styles.css`).catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn
                    label="Paste"
                    onClick={() => {
                      void readText().then((text) => {
                        if (text) update({ css: text }, "CSS pasted and applied.");
                        else say("Clipboard is empty.", "error");
                      });
                    }}
                  />
                  <Btn
                    label="Copy"
                    onClick={() => {
                      void writeText(selected.css).then(() => say("CSS copied."));
                    }}
                  />
                </div>
                <div class="flex flex-row flex-wrap gap-2">
                  {CSS_PRESETS.map((preset) => (
                    <Btn
                      key={preset.id}
                      label={preset.label}
                      active={hasPreset(selected.css, preset.id)}
                      onClick={() =>
                        update(
                          { css: hasPreset(selected.css, preset.id) ? removePreset(selected.css, preset.id) : applyPreset(selected.css, preset.id) },
                          hasPreset(selected.css, preset.id) ? "Preset removed." : "Preset added to styles.css.",
                        )
                      }
                    />
                  ))}
                </div>
              </div>

              <div class="flex flex-col gap-2">
                <div class="text-xs font-semibold">Custom JavaScript · script.js</div>
                <div class="text-xs text-muted">{selected.js.length} chars · runs after reload · boost.send/on bridge in ISOLATED world</div>
                <div class="flex flex-row flex-wrap gap-2">
                  <Btn
                    label="Edit file"
                    onClick={() => {
                      void realHost.openPath(`${engine.boostDir(selected.id)}/script.js`).catch((error) => say(errorText(error), "error"));
                    }}
                  />
                  <Btn
                    label="Paste"
                    onClick={() => {
                      void readText().then((text) => {
                        if (text) update({ js: text }, "JavaScript pasted. Reload the tab to run it.");
                        else say("Clipboard is empty.", "error");
                      });
                    }}
                  />
                  <Btn
                    label="Copy"
                    onClick={() => {
                      void writeText(selected.js).then(() => say("JavaScript copied."));
                    }}
                  />
                  <Btn
                    label={`Run: ${selected.runAt.replace("document_", "")}`}
                    onClick={() =>
                      update({
                        runAt:
                          selected.runAt === "document_idle"
                            ? "document_start"
                            : selected.runAt === "document_start"
                              ? "document_end"
                              : "document_idle",
                      })
                    }
                  />
                  <Btn label={`World: ${selected.world}`} onClick={() => update({ world: selected.world === "ISOLATED" ? "MAIN" : "ISOLATED" })} />
                  <Btn
                    label="Reload matching tabs"
                    onClick={() => {
                      void engine.reloadMatching(selected).then((count) => say(`Reloaded ${count} tab${count === 1 ? "" : "s"}.`));
                    }}
                  />
                </div>
              </div>
            </div>
          </Section>
        ) : null}

        <Section title="Folder & import" hint="plain files, git-friendly">
          <div class="flex flex-col gap-2 rounded-lg border border-border bg-surface px-3 py-3">
            <div class="text-xs text-muted truncate">{engine.dir()}</div>
            <div class="text-xs text-muted">
              Each boost is a folder: boost.json + styles.css + script.js. Edit files directly or keep the folder in git — changes apply live.
            </div>
            <div class="flex flex-row flex-wrap gap-2">
              <Btn
                label="Open folder"
                onClick={() => {
                  void realHost.openPath(engine.dir()).catch((error) => say(errorText(error), "error"));
                }}
              />
              <Btn
                label="Import from Arc"
                primary
                onClick={() => {
                  say("Reading Arc boosts…", "info");
                  void engine
                    .importFromArc()
                    .then((result) => {
                      refreshList(engine.list(), false);
                      if (result.error) say(result.error, "error");
                      else
                        say(
                          `Imported ${result.imported.length} Arc boost${result.imported.length === 1 ? "" : "s"}${
                            result.skipped.length > 0 ? ` · skipped ${result.skipped.length}` : ""
                          }.`,
                        );
                    })
                    .catch((error) => say(errorText(error), "error"));
                }}
              />
              <Btn
                label="Default folder"
                onClick={() => {
                  void engine
                    .resetDir()
                    .then(() => {
                      setDirDraft(engine.dir());
                      refreshList(engine.list(), false);
                      say("Using the default boosts folder.");
                    })
                    .catch((error) => say(errorText(error), "error"));
                }}
              />
            </div>
            <TextInput
              value={dirDraft}
              placeholder="Custom boosts folder path (e.g. a git checkout)"
              onChange={(value: string) => setDirDraft(value)}
              onSubmit={(value: string) => {
                void engine
                  .setDir(value)
                  .then(() => {
                    refreshList(engine.list(), false);
                    say("Boosts folder updated.");
                  })
                  .catch((error) => say(errorText(error), "error"));
              }}
            />
            <div class="text-xs text-muted">
              Arc import reads code Boosts from ~/Library/Application Support/Arc/boosts. Zap/font/color-only Arc Boosts live in Arc's sync database and cannot be imported from files. Arc stops working Dec 22, 2026.
            </div>
            {engine.problems().map((problem) => (
              <div key={problem} class="text-xs text-danger">
                {problem}
              </div>
            ))}
            <div class="text-xs text-muted">
              Shortcuts: ⌘⌥B toggles this site's Boost. Commands: “Boosts: Zap Element”, “Boosts: Style Element”, “Boosts: New Boost”. Plugin Inspector: ⌥⇧⌘P.
            </div>
          </div>
        </Section>
      </div>

      {confirmDelete && selected ? (
        <Modal
          open={true}
          title="Delete this Boost?"
          message={`“${selected.name}” and its folder (boost.json, styles.css, script.js) will be removed. This cannot be undone from the panel.`}
          confirmLabel="Delete"
          cancelLabel="Cancel"
          destructive={true}
          onConfirm={() => {
            const id = selected.id;
            setConfirmDelete(false);
            void engine
              .remove(id)
              .then(() => {
                refreshList(engine.list(), false);
                say("Boost deleted.");
              })
              .catch((error) => say(errorText(error), "error"));
          }}
          onCancel={() => setConfirmDelete(false)}
          onDismiss={() => setConfirmDelete(false)}
        />
      ) : null}
    </div>
  );
}

export function PagePanel(props: {}, cx: ViewContext<{}>) {
  return BoostsPanel(props, cx);
}
