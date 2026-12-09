import { execFile } from "node:child_process";

/**
 * A local notification with no dependency: osascript is present on every Mac
 * the agent runs on. Failure is silence — a banner is never worth failing a run.
 */
export function notify(title: string, message: string): void {
  if (process.platform !== "darwin" || process.env.TEMPO_NO_NOTIFY === "1") return;
  const safe = (value: string) => value.replace(/["\\]/g, "").slice(0, 180);
  const script = `display notification "${safe(message)}" with title "${safe(title)}"`;
  try {
    execFile("osascript", ["-e", script], () => {
      // Deliberately ignored.
    });
  } catch {
    // Ignored.
  }
}
