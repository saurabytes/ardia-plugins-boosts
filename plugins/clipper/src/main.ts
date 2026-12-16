// Clipper plugin runtime: capture orchestration over the page bridge,
// command handling, and markdown file saving via the engine.

import { command } from "ardia/chrome";
import { broadcast, message } from "ardia/extensions";
import { engine, realHost } from "./instance.ts";
import { TOPIC_CAPTURE_READY, TOPIC_CAPTURE_START, TOPIC_CAPTURED } from "./capture.ts";
import type { CaptureMode } from "./clip.ts";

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

async function beginCapture(mode: CaptureMode): Promise<void> {
  const started = await engine.startCapture(mode);
  await engine.openPanel();
  await notify(
    mode === "selection" ? "Clipping selection" : "Clipping page",
    `Reloading ${started.host} to capture${mode === "selection" ? " your selection" : " the readable text"}.`,
  );
}

async function handleCommand(id: string): Promise<void> {
  try {
    if (id === "clipper.toggle-panel") {
      await engine.togglePanel();
      return;
    }
    if (id === "clipper.clip-page") {
      await beginCapture("page");
      return;
    }
    if (id === "clipper.clip-selection") {
      await beginCapture("selection");
    }
  } catch (error) {
    await notify("Clipper", errorText(error));
  }
}

async function handleCaptured(payload: unknown): Promise<void> {
  try {
    const saved = await engine.handleCaptured(payload);
    await engine.openPanel();
    await notify("Clipped", `${saved.title} → ${saved.filename}`);
  } catch (error) {
    await notify("Clipper", errorText(error));
  }
}

async function main(): Promise<void> {
  const result = await engine.init();
  if (result.problems.length > 0) {
    console.warn("[Clipper]", result.problems.join(" "));
  }

  command.on((event: { command: string }) => {
    void handleCommand(event.command);
  });

  message.on((event: { topic: string; payload: unknown }) => {
    if (event.topic === TOPIC_CAPTURE_READY) {
      const pending = engine.pendingCapture();
      if (pending) broadcast(TOPIC_CAPTURE_START, { mode: pending.mode });
      return;
    }
    if (event.topic === TOPIC_CAPTURED) {
      void handleCaptured(event.payload ?? {});
    }
  });

  setInterval(() => {
    // pendingCapture() expires stale captures; make sure the script goes too.
    if (!engine.pendingCapture()) engine.stopCapture();
  }, 15000);
}

void main().catch((error) => {
  console.error("[Clipper] startup failed", error);
});
