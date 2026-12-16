// Video Controls plugin runtime: command handling and bridge wiring.
// State polling lives in the panel (2s while open); this module keeps the
// session pointed at the active tab and routes bridge messages.

import { command } from "ardia/chrome";
import { message } from "ardia/extensions";
import { activeChanged, updated } from "ardia/tabs";
import { engine, realHost } from "./instance.ts";
import { TOPIC_READY, TOPIC_STATE } from "./controller.ts";
import { LIMITS } from "./video.ts";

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

async function handleCommand(id: string): Promise<void> {
  try {
    switch (id) {
      case "video-controls.toggle-panel":
        await engine.togglePanel();
        return;
      case "video-controls.toggle-play":
        engine.sendCommand({ type: "toggle-play" });
        return;
      case "video-controls.speed-up":
        engine.stepSpeed(1);
        return;
      case "video-controls.speed-down":
        engine.stepSpeed(-1);
        return;
      case "video-controls.seek-back":
        engine.sendCommand({ type: "seek", delta: -LIMITS.SEEK_SECONDS });
        return;
      case "video-controls.seek-forward":
        engine.sendCommand({ type: "seek", delta: LIMITS.SEEK_SECONDS });
        return;
      case "video-controls.toggle-mute":
        engine.sendCommand({ type: "toggle-mute" });
        return;
    }
  } catch (error) {
    await notify("Video Controls", errorText(error));
  }
}

async function main(): Promise<void> {
  const result = await engine.init();
  if (result.problems.length > 0) {
    console.warn("[Video Controls]", result.problems.join(" "));
  }

  command.on((event: { command: string }) => {
    void handleCommand(event.command);
  });

  message.on((event: { topic: string; payload: unknown }) => {
    if (event.topic === TOPIC_STATE) {
      engine.handleState(event.payload ?? {});
      return;
    }
    if (event.topic === TOPIC_READY) {
      engine.handleReady();
    }
  });

  activeChanged.on(() => engine.onTabChanged());
  updated.on(() => engine.onTabChanged());

  // Light background poll: keeps the session synced to the active tab and
  // refreshes state every 2s while the panel is open.
  setInterval(() => engine.poll(), 2000);
}

void main().catch((error) => {
  console.error("[Video Controls] startup failed", error);
});
