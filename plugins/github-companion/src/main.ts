// GitHub Companion runtime: starts the engine (dock + 5-minute poll)
// and handles panel commands.

import { command } from "ardia/chrome";
import { engine, realHost } from "./instance.ts";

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

async function main(): Promise<void> {
  const result = await engine.init();
  if (result.problems.length > 0) {
    console.warn("[GitHub Companion]", result.problems.join(" "));
  }

  command.on((event: { command: string }) => {
    void (async () => {
      try {
        if (event.command === "github-companion.toggle-panel") {
          await engine.togglePanel();
        } else if (event.command === "github-companion.refresh") {
          await engine.openPanel();
          await engine.refresh();
        }
      } catch (error) {
        await notify("GitHub Companion", errorText(error));
      }
    })();
  });
}

void main().catch((error) => {
  console.error("[GitHub Companion] startup failed", error);
});
