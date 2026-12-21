// Boosts plugin runtime: loads file-backed boosts, applies them, handles
// commands, and runs the element picker bridge.

import { command } from "ardia/chrome";
import { broadcast, message } from "ardia/extensions";
import { active, activeChanged, closed, opened, updated } from "ardia/tabs";
import { hostOf, isWebUrl, parseDeclarationLines, primaryBoostForUrl, type Rule, type Zap } from "./boosts.ts";
import { engine, realHost } from "./instance.ts";
import { TOPIC_PICK_APPLIED, TOPIC_PICK_DONE, TOPIC_PICK_READY, TOPIC_PICK_START, TOPIC_PICKED } from "./picker.ts";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function notify(title: string, body: string): Promise<void> {
  try {
    await realHost.notify(title, body);
  } catch {
    // Notifications are best-effort.
  }
}

async function boostForActiveTab(create: boolean) {
  const tab = active();
  if (!tab || !isWebUrl(tab.url)) return null;
  const existing = primaryBoostForUrl(engine.list(), tab.url);
  if (existing) return existing;
  if (!create) return null;
  return engine.newBoostForUrl(tab.url);
}

async function beginPick(mode: "zap" | "style"): Promise<void> {
  const tab = active();
  const boost = await boostForActiveTab(true);
  if (!boost) {
    await notify("Boosts", "Open a website first, then zap or style an element.");
    return;
  }
  const started = await engine.startPick(boost.id, mode, tab?.windowId);
  await engine.openPanel(tab?.windowId);
  await notify(
    mode === "zap" ? "Zap mode" : "Style an element",
    mode === "zap"
      ? `Reloading ${started.host} — click elements to hide them, then Done.`
      : `Reloading ${started.host} — click an element to create a CSS rule.`,
  );
}

async function handleCommand(id: string): Promise<void> {
  try {
    if (id === "boosts.toggle-panel") {
      await engine.togglePanel();
      return;
    }
    if (id === "boosts.toggle-site") {
      const tab = active();
      if (!tab || !isWebUrl(tab.url)) {
        await notify("Boosts", "Open a website first, then toggle its Boost.");
        return;
      }
      const boost = await engine.toggleForUrl(tab.url);
      await notify(boost.enabled ? "Boost on" : "Boost off", `${boost.name} · ${hostOf(tab.url)}`);
      return;
    }
    if (id === "boosts.zap") {
      await beginPick("zap");
      return;
    }
    if (id === "boosts.style-element") {
      await beginPick("style");
      return;
    }
    if (id === "boosts.new-site") {
      const tab = active();
      const boost = await boostForActiveTab(true);
      if (!boost) {
        await notify("Boosts", "Open a website first, then create a Boost for it.");
        return;
      }
      await engine.openPanel(tab?.windowId);
      await notify("Boost ready", `${boost.name} — customize it in the Boosts panel.`);
    }
  } catch (error) {
    await notify("Boosts", errorText(error));
  }
}

interface PickedPayload {
  mode?: string;
  selector?: string;
  relatedSelector?: string | null;
  relatedCount?: number;
  candidates?: { selector: string; kind: string; count: number }[];
  css?: string;
  label?: string;
}

async function handlePicked(payload: PickedPayload): Promise<void> {
  const windowId = active()?.windowId;
  const boostId = engine.pendingPick()?.boostId ?? (await boostForActiveTab(false))?.id;
  if (!boostId) return;
  try {
    if (payload.mode === "zap" && typeof payload.selector === "string") {
      const zap: Zap = {
        selector: payload.selector,
        relatedSelector: typeof payload.relatedSelector === "string" ? payload.relatedSelector : null,
        useRelated: false,
        relatedCount: typeof payload.relatedCount === "number" ? payload.relatedCount : 0,
        label: typeof payload.label === "string" ? payload.label : payload.selector,
      };
      await engine.addZap(boostId, zap);
      engine.notifyPickApplied({ mode: "zap", boostId });
      broadcast(TOPIC_PICK_APPLIED, { mode: payload.mode, boostId });
      return;
    }
    if (payload.mode === "copy" && Array.isArray(payload.candidates) && payload.candidates.length > 0) {
      const candidates = payload.candidates
        .filter((candidate) => candidate && typeof candidate.selector === "string")
        .map((candidate) => candidate.selector);
      if (candidates.length === 0) {
        engine.stopPick();
        return;
      }
      const declarations = parseDeclarationLines(typeof payload.css === "string" ? payload.css : "");
      if (declarations.length === 0) {
        engine.stopPick();
        await notify("Boosts", "No styles could be captured from that element.");
        return;
      }
      const unique = payload.candidates.find((candidate) => candidate.count === 1);
      const rule: Rule = {
        selector: unique?.selector ?? candidates[0],
        candidates,
        declarations,
        label: typeof payload.label === "string" ? payload.label : candidates[0],
      };
      await engine.addRule(boostId, rule);
      engine.notifyPickApplied({ mode: "copy", boostId });
      broadcast(TOPIC_PICK_APPLIED, { mode: payload.mode, boostId });
      engine.stopPick();
      await engine.openPanel(windowId);
      await notify("Styles copied", "The element's styles are in a new rule — edit the declarations to override them.");
      return;
    }
    if (payload.mode === "style" && Array.isArray(payload.candidates) && payload.candidates.length > 0) {
      const candidates = payload.candidates
        .filter((candidate) => candidate && typeof candidate.selector === "string")
        .map((candidate) => candidate.selector);
      if (candidates.length === 0) {
        engine.stopPick();
        return;
      }
      const unique = payload.candidates.find((candidate) => candidate.count === 1);
      const rule: Rule = {
        selector: unique?.selector ?? candidates[0],
        candidates,
        declarations: [],
        label: typeof payload.label === "string" ? payload.label : candidates[0],
      };
      await engine.addRule(boostId, rule);
      engine.notifyPickApplied({ mode: "style", boostId });
      broadcast(TOPIC_PICK_APPLIED, { mode: payload.mode, boostId });
      engine.stopPick();
      await engine.openPanel(windowId);
      await notify("CSS rule added", "Style that element in the Boosts panel.");
    }
  } catch (error) {
    await notify("Boosts", errorText(error));
  }
}

async function main(): Promise<void> {
  const result = await engine.init();
  if (result.problems.length > 0) {
    console.warn("[Boosts]", result.problems.join(" "));
  }

  command.on((event: { command: string }) => {
    void handleCommand(event.command);
  });

  // Keep each open window's panel attached to that window's active tab, clean
  // up mounts if a window is closed, and fan out tab updates through the engine
  // so mounted panel views can subscribe and unsubscribe cleanly with zero
  // zombie listeners on ardia/tabs.
  activeChanged.on((tab?: { id?: string; windowId?: string } | null) => {
    void engine.syncWindowPanels({ checkClosed: false });
    engine.notifyTabEvent({ kind: "active", tab });
  });
  updated.on((tab?: { id?: string; windowId?: string } | null) => {
    engine.notifyTabEvent({ kind: "updated", tab });
  });
  closed.on(() => {
    void engine.syncWindowPanels({ checkClosed: true });
  });
  opened.on(() => {
    void engine.syncWindowPanels({ checkClosed: false });
  });

  message.on((event: { topic: string; payload: unknown }) => {
    if (event.topic === TOPIC_PICK_READY) {
      const pending = engine.pendingPick();
      if (pending) broadcast(TOPIC_PICK_START, { mode: pending.mode });
      return;
    }
    if (event.topic === TOPIC_PICKED) {
      void handlePicked((event.payload ?? {}) as PickedPayload);
      return;
    }
    if (event.topic === TOPIC_PICK_DONE) {
      const done = (event.payload ?? {}) as { mode?: string; zapped?: number };
      engine.stopPick();
      engine.notifyPickDone();
      if (done.mode === "zap") {
        const count = typeof done.zapped === "number" ? done.zapped : 0;
        void notify("Zap done", count > 0 ? `Hid ${count} element${count === 1 ? "" : "s"}. Restore any of them in the Boosts panel.` : "Nothing was zapped.");
      }
    }
  });
}

void main().catch((error) => {
  console.error("[Boosts] startup failed", error);
});
