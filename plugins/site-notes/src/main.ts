// Site Notes plugin runtime: loads file-backed notes, handles commands,
// and (when enabled) nudges once per tab session on pinned-note sites.

import { command } from "ardia/chrome";
import { activeChanged, closed, updated } from "ardia/tabs";
import { engine, realHost } from "./instance.ts";
import type { TabLike } from "./engine.ts";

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

function toTab(tab: { id: string; url: string; title: string; favicon?: string | null } | null): TabLike | null {
  if (!tab) return null;
  return { id: tab.id, url: tab.url, title: tab.title, favicon: tab.favicon ?? null };
}

async function handleCommand(id: string): Promise<void> {
  try {
    if (id === "site-notes.toggle-panel") {
      await engine.togglePanel();
      return;
    }
    if (id === "site-notes.quick-add") {
      // Open (or reopen) the panel focused on this site; the panel's
      // auto-select follows the active tab on (re)open, and its
      // quick-add box is the first control in the note card.
      const tab = engine.activeTab();
      await engine.openPanel();
      if (!tab || !engine.activeHost()) {
        await notify("Site Notes", "Open a website first, then quick-add a note for it.");
      }
      return;
    }
    if (id === "site-notes.toggle-pin") {
      const note = await engine.togglePinForActiveTab();
      await notify(note.pinned ? "Note pinned" : "Note unpinned", `${note.title} · ${note.host}`);
    }
  } catch (error) {
    await notify("Site Notes", errorText(error));
  }
}

async function main(): Promise<void> {
  const result = await engine.init();
  if (result.problems.length > 0) {
    console.warn("[Site Notes]", result.problems.join(" "));
  }

  command.on((event: { command: string }) => {
    void handleCommand(event.command);
  });

  activeChanged.on((tab: TabLike | null) => {
    void engine.checkPinnedNotify(toTab(tab));
  });
  updated.on((tab: TabLike | null) => {
    void engine.checkPinnedNotify(toTab(tab));
  });
  closed.on((event: { tabId?: string; id?: string }) => {
    const tabId = event?.tabId ?? event?.id;
    if (typeof tabId === "string") engine.onTabClosed(tabId);
  });

  await engine.checkPinnedNotify(engine.activeTab());
}

void main().catch((error) => {
  console.error("[Site Notes] startup failed", error);
});
