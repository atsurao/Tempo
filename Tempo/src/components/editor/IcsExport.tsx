import { useState } from "react";
import { Download } from "lucide-react";
import { useItems, useProjects } from "../../db/hooks";
import { saveTextFile } from "../../lib/desktop";
import { buildIcsExport, exportableEvents } from "../../lib/icsExport";
import { useUI } from "../../store/ui";
import { Select } from "../ui/Select";

/**
 * Calendar export for the settings dialog. The JSON backup remains the full
 * copy of the workspace; this writes the events an outside calendar can read.
 */
export function IcsExport() {
  const items = useItems();
  const projects = useProjects();
  const toast = useUI((s) => s.toast);
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);

  const count = exportableEvents(items, projectId || null).filter((item) => !item.cancelled)
    .length;

  const exportCalendar = async () => {
    setBusy(true);
    try {
      const result = buildIcsExport(items, projects, { projectId: projectId || null });
      if (result.count === 0) {
        toast("There are no events to export.", { tone: "error" });
        return;
      }
      const path = await saveTextFile(
        result.text,
        result.fileName,
        "text/calendar;charset=utf-8",
      );
      toast(
        path ? `Calendar saved to ${path}` : `Calendar saved as ${result.fileName}`,
        { tone: "success" },
      );
    } catch {
      toast("The calendar could not be exported.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="settings-row" data-setting="data-ics-export">
        <span className="settings-label">Export calendar</span>
        <div className="settings-control ics-export-control">
          <Select
            value={projectId}
            ariaLabel="Calendar to export"
            style={{ width: 150, flex: "none" }}
            options={[
              { value: "", label: "All calendars" },
              ...projects.map((project) => ({ value: project.id, label: project.name })),
            ]}
            onChange={setProjectId}
          />
          <button
            className="btn sm"
            disabled={busy || count === 0}
            onClick={() => void exportCalendar()}
          >
            <Download size={11} /> {busy ? "Exporting…" : "Export .ics"}
          </button>
        </div>
      </div>
      <div className="faint settings-hint">
        {count > 0 ? `${count === 1 ? "1 event" : `${count} events`} ready. ` : "No events to export. "}
        Events only; use Export JSON for a full backup. Repeating series keep their dates
        and edited occurrences.
      </div>
    </div>
  );
}
