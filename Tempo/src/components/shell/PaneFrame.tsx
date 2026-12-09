import { useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { useUI, type PaneRef } from "../../store/ui";
import { useIsMobile } from "../../hooks/useIsMobile";
import { usePullToSync } from "../../hooks/usePullToSync";
import { useSyncNow } from "../../hooks/useSyncNow";

interface Props {
  pane: PaneRef;
  title: string;
  icon: React.ReactNode;
  actions?: React.ReactNode;
  canRemove: boolean;
  children: React.ReactNode;
}

export function PaneFrame({ pane, title, icon, actions, canRemove, children }: Props) {
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(title);
  const setPaneTitle = useUI((s) => s.setPaneTitle);
  const removePane = useUI((s) => s.removePane);
  const mobile = useIsMobile();
  const { syncing, sync } = useSyncNow();
  // The calendar also has a sync button beside its zoom controls; every other
  // phone view offers the gesture instead, where a header button is far away.
  const pull = usePullToSync({
    enabled: mobile && pane.kind !== "calendar",
    syncing,
    onSync: () => void sync(),
  });

  return (
    <section className="pane" style={{ flexGrow: pane.size }}>
      <header className="pane-head">
        <div
          className="pane-title"
          onDoubleClick={() => {
            setValue(pane.title ?? title);
            setRenaming(true);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setValue(pane.title ?? title);
            setRenaming(true);
          }}
          title="Double-click or long-press to rename"
        >
          {icon}
          {renaming ? (
            <input
              className="input bare"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onBlur={() => {
                setRenaming(false);
                setPaneTitle(pane.id, value.trim());
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setRenaming(false);
                  setPaneTitle(pane.id, value.trim());
                }
                if (e.key === "Escape") setRenaming(false);
              }}
            />
          ) : (
            <span>{pane.title || title}</span>
          )}
        </div>
        <div className="spacer" />
        <div className="pane-actions">
          {actions}
          {canRemove && (
            <button
              className="icon-btn"
              title="Close pane"
              onClick={() => removePane(pane.id)}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </header>
      <div className="pane-body" {...pull.handlers}>
        {mobile && (pull.distance > 0 || syncing) && (
          <div
            className="sync-pull"
            data-ready={pull.ready && !syncing}
            data-syncing={syncing || undefined}
            aria-hidden="true"
            style={
              syncing
                ? { opacity: 1, transform: "translate(-50%, 0)" }
                : {
                    opacity: Math.min(1, pull.distance / 40),
                    transform: `translate(-50%, ${Math.min(18, pull.distance / 4)}px)`,
                  }
            }
          >
            <RefreshCw size={12} className={syncing ? "sync-spin" : undefined} />
            <span>{syncing ? "Syncing…" : pull.ready ? "Release to sync" : "Pull to sync"}</span>
          </div>
        )}
        {children}
      </div>
    </section>
  );
}
