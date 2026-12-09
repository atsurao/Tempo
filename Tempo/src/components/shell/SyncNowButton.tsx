import { RefreshCw } from "lucide-react";
import { useSyncNow } from "../../hooks/useSyncNow";

/** One-tap sync for the desktop top bar and the phone's calendar header. */
export function SyncNowButton({ size = 15 }: { size?: number }) {
  const { syncing, sync } = useSyncNow();
  return (
    <button
      className="icon-btn sync-now-btn no-drag"
      title={syncing ? "Syncing…" : "Sync now"}
      aria-label="Sync now"
      aria-busy={syncing || undefined}
      disabled={syncing}
      onClick={() => void sync()}
    >
      <RefreshCw size={size} className={syncing ? "sync-spin" : undefined} />
    </button>
  );
}