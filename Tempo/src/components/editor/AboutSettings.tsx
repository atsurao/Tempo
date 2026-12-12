import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { useUI } from "../../store/ui";
import { Switch } from "../ui/Switch";
import { VERSION_LABEL } from "../../lib/version";
import { openExternal } from "../../lib/desktop";
import {
  checkForUpdates,
  installHint,
  platformOf,
  type AvailableUpdate,
  type UpdateCheck,
} from "../../lib/updates";
import { readUpdateConfig, writeUpdateConfig } from "../../lib/appSettings";

/**
 * The running build and its update check. A check is opt-in; the pane can
 * run one on demand and keeps the last result, so a check at launch is still
 * visible here after it happens.
 */
export function AboutSettings() {
  const toast = useUI((s) => s.toast);
  const [autoCheck, setAutoCheck] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UpdateCheck | null>(null);
  const [saved, setSaved] = useState<AvailableUpdate | null>(null);
  const [lastCheckAt, setLastCheckAt] = useState<number | null>(null);

  const platform = platformOf(typeof navigator === "undefined" ? "" : navigator.userAgent);

  useEffect(() => {
    void readUpdateConfig()
      .then((config) => {
        setAutoCheck(config.autoCheck);
        setSaved(config.latest);
        setLastCheckAt(config.lastCheckAt);
      })
      .catch(() => setAutoCheck(false));
  }, []);

  const check = async () => {
    setBusy(true);
    const next = await checkForUpdates();
    setResult(next);
    setBusy(false);
    const update = next.kind === "available" ? next.update : null;
    setSaved(update);
    const config = await writeUpdateConfig({
      lastCheckAt: Date.now(),
      latest: update,
    }).catch(() => null);
    setLastCheckAt(config?.lastCheckAt ?? Date.now());
    if (update) toast(`Tempo ${update.version} is available`);
  };

  const available = result?.kind === "available" ? result.update : saved;
  const status = result
    ? result.kind === "available"
      ? `Tempo ${result.update.version} is available.`
      : result.kind === "current"
        ? `Tempo ${result.version} is the newest release.`
        : result.kind === "unpublished"
          ? "No published release yet."
          : result.kind === "unsupported"
            ? "Update checks are for the desktop apps."
            : result.message
    : available
      ? `Tempo ${available.version} is available.`
      : lastCheckAt
        ? "No newer release found."
        : "Not checked yet.";

  return (
    <>
      <div className="settings-row" data-setting="about-version">
        <span className="settings-label">Version</span>
        <div className="settings-control">
          <span className="settings-value">Tempo {VERSION_LABEL}</span>
        </div>
      </div>
      <div className="faint settings-hint">
        Local-first: tasks, notes and settings stay in this device's database.
      </div>

      <div className="settings-row" data-setting="about-updates">
        <span className="settings-label">Check at launch</span>
        <div className="settings-control">
          <span className="settings-value">
            {autoCheck == null ? "Loading…" : autoCheck ? "Once a day" : "Manual"}
          </span>
          <Switch
            checked={autoCheck === true}
            disabled={autoCheck == null}
            label="Check for updates when Tempo starts"
            onChange={(on) => {
              setAutoCheck(on);
              void writeUpdateConfig({ autoCheck: on });
            }}
          />
        </div>
      </div>
      <div className="faint settings-hint">
        Asks GitHub for the newest published release, at most once a day. No
        workspace data and no identifier is sent.
      </div>

      <div className="settings-row" data-setting="about-latest">
        <span className="settings-label">Latest release</span>
        <div className="settings-control">
          <span
            className="settings-value settings-update-status"
            role="status"
            aria-live="polite"
          >
            {status}
          </span>
          <button className="btn sm" onClick={() => void check()} disabled={busy} aria-busy={busy}>
            <RefreshCw size={11} /> {busy ? "Checking…" : "Check now"}
          </button>
        </div>
      </div>

      {available && (
        <div className="settings-update-card">
          <div>
            <div className="settings-update-title">Tempo {available.version}</div>
            <div className="faint settings-update-note">
              {available.pageOnly
                ? "This release has no installer for this system yet. The release page has the files."
                : installHint(platform)}
            </div>
          </div>
          <button
            className="btn sm primary"
            onClick={() => void openExternal(available.downloadUrl)}
          >
            <Download size={11} /> {available.pageOnly ? "Open release" : "Download"}
          </button>
        </div>
      )}

      {available?.notes && (
        <div className="settings-update-notes">
          <span className="settings-update-notes-title">What changed</span>
          <p>
            {available.notes.slice(0, 600)}
            {available.notes.length > 600 ? "…" : ""}
          </p>
        </div>
      )}

      <div className="faint settings-hint">
        Tempo replaces the installed app with the downloaded build. One-click
        install needs a signed, notarized build and an update signing key; these
        builds do not have them yet.
      </div>
    </>
  );
}
