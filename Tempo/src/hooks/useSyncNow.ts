import { useCallback, useRef, useState } from "react";
import { db } from "../db/db";
import { useUI } from "../store/ui";
import { syncNow } from "../lib/sync/setup";
import { messageOf, runSummary } from "../lib/sync/summary";

/**
 * The one manual sync behind the top-bar button, the calendar button and the
 * pull-to-sync gesture. A disabled or paused device gets a pointer to Settings
 * instead of a sync error, and every pass reports through the toast stack.
 */
export function useSyncNow() {
  const toast = useUI((s) => s.toast);
  const [syncing, setSyncing] = useState(false);
  const busy = useRef(false);

  const sync = useCallback(async (): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setSyncing(true);
    try {
      const device = await db.syncDevice.get("local");
      if (!device?.enabled || device.paused) {
        toast("Sync is off. Turn it on in Settings → Sync.");
        return false;
      }
      toast(runSummary(await syncNow()));
      return true;
    } catch (error) {
      toast(messageOf(error));
      return false;
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }, [toast]);

  return { syncing, sync };
}