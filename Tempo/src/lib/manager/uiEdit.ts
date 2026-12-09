import type { Item } from "../../types";
import type { Proposal, ProposalKind, ProposalPayload } from "./types";

/**
 * The review card edits a proposal, not an item: a `update_item` payload may
 * carry only the one field the manager wanted to move. Prefill the form from
 * the target item, and send back only what the person actually changed, so an
 * untouched title or location cannot be overwritten with an empty string.
 */

export interface ManagerEditFields {
  title: string;
  start: string;
  end: string;
  due: string;
  location: string;
  statement: string;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function localInput(ts: number | null | undefined): string {
  if (ts == null) return "";
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function fromLocalInput(value: string): number | null {
  if (!value) return null;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : null;
}

export function editFieldsFor(proposal: Proposal, target: Item | null | undefined): ManagerEditFields {
  const payload = proposal.payload;
  return {
    title: payload.title ?? target?.title ?? "",
    start: localInput(payload.start ?? target?.start),
    end: localInput(payload.end ?? target?.end),
    due: localInput(payload.dueAt ?? target?.dueAt),
    location: payload.location ?? target?.location ?? "",
    statement: payload.statement ?? "",
  };
}

/** Only changed fields become edits; creates carry their whole field set. */
export function editsFromFields(
  kind: ProposalKind,
  initial: ManagerEditFields,
  fields: ManagerEditFields,
): ProposalPayload {
  const edits: ProposalPayload = {};
  const isCreate = kind === "create_event" || kind === "create_task";

  if (isCreate || fields.title !== initial.title) edits.title = fields.title.trim();

  if (isCreate || fields.start !== initial.start) {
    const start = fromLocalInput(fields.start);
    if (start != null) edits.start = start;
  }
  if (isCreate || fields.end !== initial.end) {
    const end = fromLocalInput(fields.end);
    if (end != null) edits.end = end;
  }
  if (isCreate || fields.due !== initial.due) {
    const due = fromLocalInput(fields.due);
    if (due != null) edits.dueAt = due;
  }
  if (isCreate || fields.location !== initial.location) {
    edits.location = fields.location.trim();
  }
  if (kind === "add_preference" && fields.statement !== initial.statement) {
    edits.statement = fields.statement.trim();
  }
  return edits;
}
