import type { SyncRunResult } from "./engine";

/** A thrown sync error, worded the way the toast and the settings card show it. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What one pass did, in the order a reader cares about it. */
export function runSummary(run: SyncRunResult): string {
  const parts: string[] = [];
  if (run.flush.written > 0) {
    parts.push(`${run.flush.written} batch${run.flush.written === 1 ? "" : "es"} written`);
  }
  const received = run.pull.appliedBatches + run.pull.appliedSnapshots;
  if (received > 0) {
    parts.push(`${received} change${received === 1 ? "" : "s"} received`);
  }
  if (run.pull.merged > 0) {
    parts.push(`${run.pull.merged} edit${run.pull.merged === 1 ? "" : "s"} combined`);
  }
  if (run.pull.conflicts > 0) {
    parts.push(`${run.pull.conflicts} conflict${run.pull.conflicts === 1 ? "" : "s"}`);
  }
  if (run.pull.blocked.length > 0) {
    parts.push("some changes need a choice");
  }
  if (run.flush.pending > 0) {
    parts.push(
      `${run.flush.pending} batch${run.flush.pending === 1 ? "" : "es"} still queued`,
    );
  }
  if (run.flush.error || run.pull.errors.length > 0) {
    parts.push(run.flush.error ?? run.pull.errors[0]?.message ?? "a sync error");
  }
  return parts.length ? parts.join(" · ") : "Everything is up to date.";
}