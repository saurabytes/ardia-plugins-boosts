// Boosts plugin runtime: loads file-backed boosts, applies them, handles
// commands, and runs the element picker bridge.

import { command } from "ardia/chrome";
import { broadcast, message } from "ardia/extensions";
import { activeChanged, closed, opened, updated } from "ardia/tabs";
import { hostOf, isWebUrl, parseDeclarationLines, primaryBoostForUrl, type Rule, type Zap } from "./boosts.ts";
import { engine, realHost } from "./instance.ts";
import {
  TOPIC_PICK_ALIVE,
  TOPIC_PICK_APPLIED,
  TOPIC_PICK_DONE,
  TOPIC_PICK_FAILED,
  TOPIC_PICK_READY,
  TOPIC_PICKED,
  TOPIC_UNPICK,
  TOPIC_ZAP_COUNTS,
} from "./picker.ts";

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

async function boostForTarget(create: boolean) {
  const tab = engine.commandTarget();
  if (!tab || !isWebUrl(tab.url)) return null;
  const existing = primaryBoostForUrl(engine.list(), tab.url);
  if (existing) return existing;
  return create ? engine.newBoostForUrl(tab.url) : null;
}

async function reportPanelError(): Promise<void> {
  const problem = engine.lastPanelError();
  if (problem) await notify("Boosts", problem);
}

async function showPanel(windowId?: string, tabId?: string): Promise<void> {
  if (!(await engine.openPanel(windowId, tabId))) await reportPanelError();
}

async function beginPick(mode: "zap" | "style"): Promise<void> {
  const tab = engine.commandTarget();
  const boost = await boostForTarget(true);
  if (!boost) {
    await notify("Boosts", "Open a website first, then zap or style an element.");
    return;
  }
  const started = await engine.startPick(boost.id, mode, tab?.windowId, tab?.id);
  await showPanel(tab?.windowId, tab?.id);
  const where = started.reloaded ? `Reloading ${started.host}` : `On ${started.host}`;
  await notify(
    mode === "zap" ? "Zap mode" : "Style an element",
    mode === "zap" ? `${where} — click elements to hide them, then Done.` : `${where} — click an element to create a CSS rule.`,
  );
}

async function handleCommand(id: string): Promise<void> {
  try {
    if (id === "boosts.toggle-panel") {
      await engine.togglePanel();
      await reportPanelError();
      return;
    }
    if (id === "boosts.toggle-site") {
      const tab = engine.commandTarget();
      if (!tab || !isWebUrl(tab.url)) {
        await notify("Boosts", "Open a website first, then toggle its Boost.");
        return;
      }
      const boost = await engine.toggleForUrl(tab.url);
      await notify(boost.enabled ? "Boost on" : "Boost off", `${boost.name} · ${hostOf(tab.url)}`);
      return;
    }
    if (id === "boosts.undo" || id === "boosts.redo") {
      const direction = id === "boosts.undo" ? "undo" : "redo";
      const done = await engine[direction]();
      const title = direction === "undo" ? "Undone" : "Redone";
      if (!done) await notify("Boosts", `Nothing to ${direction}.`);
      else await notify(title, `${done.boostName} · ${done.what}${done.needsReload ? " · reload the tab to run the script" : ""}`);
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
      const tab = engine.commandTarget();
      const boost = await boostForTarget(true);
      if (!boost) {
        await notify("Boosts", "Open a website first, then create a Boost for it.");
        return;
      }
      await showPanel(tab?.windowId, tab?.id);
      await notify("Boosts", `${boost.name} is ready to customize in the Boosts panel.`);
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
  const pending = engine.pendingPick();
  const target = pending ? null : engine.commandTarget();
  const windowId = pending?.windowId ?? target?.windowId;
  const tabId = pending?.tabId ?? target?.id;
  const boostId = pending?.boostId ?? (await boostForTarget(false))?.id;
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
      engine.sendZaps(boostId);
      engine.notifyPickApplied({ mode: "zap", boostId });
      return;
    }
    if (payload.mode === "copy" && Array.isArray(payload.candidates) && payload.candidates.length > 0) {
      const candidates = payload.candidates
        .filter((candidate) => candidate && typeof candidate.selector === "string")
        .map((candidate) => candidate.selector);
      if (candidates.length === 0) {
        engine.endPick();
        return;
      }
      const declarations = parseDeclarationLines(typeof payload.css === "string" ? payload.css : "");
      if (declarations.length === 0) {
        engine.endPick();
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
      const { index: ruleIndex } = await engine.addRule(boostId, rule);
      engine.notifyPickApplied({ mode: "copy", boostId, ruleIndex });
      broadcast(TOPIC_PICK_APPLIED, { mode: payload.mode, boostId });
      engine.stopPick();
      await showPanel(windowId, tabId);
      await notify("Styles copied", "The element's styles are in its CSS rule — edit the declarations to override them.");
      return;
    }
    if (payload.mode === "style" && Array.isArray(payload.candidates) && payload.candidates.length > 0) {
      const candidates = payload.candidates
        .filter((candidate) => candidate && typeof candidate.selector === "string")
        .map((candidate) => candidate.selector);
      if (candidates.length === 0) {
        engine.endPick();
        return;
      }
      const unique = payload.candidates.find((candidate) => candidate.count === 1);
      const rule: Rule = {
        selector: unique?.selector ?? candidates[0],
        candidates,
        declarations: [],
        label: typeof payload.label === "string" ? payload.label : candidates[0],
      };
      const { index: ruleIndex } = await engine.addRule(boostId, rule);
      engine.notifyPickApplied({ mode: "style", boostId, ruleIndex });
      broadcast(TOPIC_PICK_APPLIED, { mode: payload.mode, boostId });
      engine.stopPick();
      await showPanel(windowId, tabId);
      await notify("CSS rule added", "Style that element in the Boosts panel.");
    }
  } catch (error) {
    // The page stops picking once a style or copy pick is made, so end it here
    // too. Zapping goes on after a failed save.
    if (pending && pending.mode !== "zap" && engine.pendingPick() === pending) engine.endPick();
    broadcast(TOPIC_PICK_FAILED, { message: errorText(error) });
    await notify("Boosts", errorText(error));
  }
}

async function handleUnpick(): Promise<void> {
  try {
    await engine.unpick();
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

  // Clean up panels whose tab or window closed, and pass tab changes to open
  // panels through the engine so they can subscribe and unsubscribe cleanly.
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
    void engine.closeStaleTabs();
  });

  message.on((event: { topic: string; payload: unknown }) => {
    if (event.topic === TOPIC_PICK_READY) {
      engine.pickerReady((event.payload ?? {}) as { id?: string; href?: string; visible?: boolean });
      return;
    }
    if (event.topic === TOPIC_PICK_ALIVE) {
      engine.pickerAlive((event.payload ?? {}) as { request?: string; id?: string });
      return;
    }
    if (event.topic === TOPIC_ZAP_COUNTS) {
      engine.zapCounts((event.payload ?? {}) as { request?: string; counts?: Record<string, unknown> });
      return;
    }
    if (event.topic === TOPIC_UNPICK) {
      void handleUnpick();
      return;
    }
    if (event.topic === TOPIC_PICKED) {
      void handlePicked((event.payload ?? {}) as PickedPayload);
      return;
    }
    if (event.topic === TOPIC_PICK_DONE) {
      const done = (event.payload ?? {}) as { mode?: string; zapped?: number };
      engine.endPick();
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
