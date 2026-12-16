// Reader plugin runtime: command handling, extractor bridge, and tab
// lifecycle wiring for the reading session.

import { command } from "ardia/chrome";
import { message } from "ardia/extensions";
import { activeChanged, closed, updated } from "ardia/tabs";
import { engine, realHost } from "./instance.ts";
import { TOPIC_ARTICLE, TOPIC_TREE } from "./extractor.ts";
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
  if (id !== "reader.toggle") return;
  try {
    const result = await engine.toggleForActiveTab();
    if (result === "unavailable") {
      await notify("Reader", "Open a web article first, then toggle Reader.");
    }
  } catch (error) {
    await notify("Reader", errorText(error));
  }
}

function main(): void {
  command.on((event: { command: string }) => {
    void handleCommand(event.command);
  });

  message.on((event: { topic: string; payload: unknown }) => {
    if (event.topic === TOPIC_TREE) {
      engine.handleTree(event.payload);
      return;
    }
    if (event.topic === TOPIC_ARTICLE) {
      engine.handleArticle(event.payload);
    }
  });

  activeChanged.on((tab: TabLike | null) => {
    engine.onActiveTabChanged(toTab(tab));
  });
  updated.on((tab: TabLike | null) => {
    engine.onTabUpdated(toTab(tab));
  });
  closed.on((event: { tabId?: string; id?: string }) => {
    const tabId = event?.tabId ?? event?.id;
    if (typeof tabId === "string") engine.onTabClosed(tabId);
  });
}

try {
  main();
} catch (error) {
  console.error("[Reader] startup failed", error);
}
