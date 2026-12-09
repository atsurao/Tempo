import { ToolArgumentError } from "./errors";
import type { ToolDefinition, ToolName } from "./tools";

/**
 * Tool arguments are checked here, not trusted from the model. A bad call is
 * rejected with a readable error and handed back, so the model can correct
 * itself; nothing reaches the runtime unchecked.
 */

type JsonSchema = Record<string, unknown>;

const number = { type: "number" } as const;
const text = { type: "string" } as const;

/**
 * Optional tool arguments may be omitted, but gpt-oss often sends null for
 * them. Groq validates the generated call against this schema and rejects a
 * null before Tempo can normalize it, so every optional property must admit
 * null explicitly. validateToolArgs treats it as absent.
 */
function nullable(type: string): JsonSchema {
  return { type: [type, "null"] };
}

function nullableEnum(values: readonly string[]): JsonSchema {
  return { ...nullable("string"), enum: [...values, null] };
}

const RATIONALE_MAX = 240;

/** Every write needs a reason the activity log can show. */
function requireRationale(args: Record<string, unknown>): string {
  const value = args.rationale;
  if (!present(value)) {
    throw new ToolArgumentError(
      '"rationale" needs one short sentence explaining why this action follows from the request.',
    );
  }
  if (typeof value !== "string") {
    throw new ToolArgumentError('"rationale" must be a short sentence.');
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) {
    throw new ToolArgumentError('"rationale" must not be blank.');
  }
  return text.length > RATIONALE_MAX
    ? `${text.slice(0, RATIONALE_MAX - 1).trimEnd()}…`
    : text;
}

const rationaleSchema: JsonSchema = {
  type: "string",
  description:
    "One short sentence explaining why this action follows from the request or evidence. No reasoning steps.",
};

export const TOOL_SCHEMAS: Record<ToolName, JsonSchema> = {
  getItems: {
    type: "object",
    properties: {
      from: { ...number, description: "Start of the range, ms since epoch." },
      to: { ...number, description: "End of the range, ms since epoch." },
    },
    required: ["from", "to"],
    additionalProperties: false,
  },
  findFreeSlots: {
    type: "object",
    properties: {
      from: number,
      to: number,
      durationMin: {
        ...nullable("number"),
        description: "Wanted block length in minutes.",
      },
    },
    required: ["from", "to"],
    additionalProperties: false,
  },
  summarize: {
    type: "object",
    properties: { from: number, to: number },
    required: ["from", "to"],
    additionalProperties: false,
  },
  finish: {
    type: "object",
    properties: {
      summary: { ...text, description: "One line describing what this run did." },
      itemIds: {
        ...nullable("array"),
        items: nullable("string"),
        description: "Items the answer is built from, for citation.",
      },
    },
    required: ["summary"],
    additionalProperties: false,
  },
  createEvent: {
    type: "object",
    properties: {
      title: text,
      rationale: rationaleSchema,
      start: { ...number, description: "Start, ms since epoch." },
      end: { ...number, description: "End, ms since epoch." },
      allDay: nullable("boolean"),
      location: nullable("string"),
      recurrence: {
        ...nullable("object"),
        description: "Pass an RFC 5545 rule only when the source states a repeat.",
        properties: { rrule: nullable("string") },
        required: ["rrule"],
        additionalProperties: false,
      },
    },
    required: ["title", "rationale", "start", "end"],
    additionalProperties: false,
  },
  createTask: {
    type: "object",
    properties: {
      title: text,
      rationale: rationaleSchema,
      dueAt: {
        ...nullable("number"),
        description: "Due date, ms since epoch. Omit it when there is no deadline.",
      },
      dueAllDay: nullable("boolean"),
      start: { ...nullable("number"), description: "Optional start, ms since epoch." },
      location: nullable("string"),
    },
    required: ["title", "rationale"],
    additionalProperties: false,
  },
  updateItem: {
    type: "object",
    properties: {
      targetId: text,
      rationale: rationaleSchema,
      patch: { type: "object", description: "Item fields to change." },
    },
    required: ["targetId", "rationale", "patch"],
    additionalProperties: false,
  },
  completeTask: {
    type: "object",
    properties: { targetId: text, rationale: rationaleSchema },
    required: ["targetId", "rationale"],
    additionalProperties: false,
  },
  askUser: {
    type: "object",
    properties: {
      question: text,
      rationale: rationaleSchema,
      options: {
        ...nullable("array"),
        items: nullable("string"),
        description: "Optional preset answers. Omit it or use [] when there are none.",
      },
    },
    required: ["question", "rationale"],
    additionalProperties: false,
  },
  addPreference: {
    type: "object",
    properties: {
      statement: { ...text, description: "One sentence, e.g. 'keep events to 30 minutes'." },
      rationale: rationaleSchema,
      domain: nullableEnum(["duration", "time_of_day", "scheduling", "email", "other"]),
    },
    required: ["statement", "rationale"],
    additionalProperties: false,
  },
};

export interface ToolSpec {
  name: ToolName;
  description: string;
  parameters: JsonSchema;
}

export function toolSpecs(definitions: readonly ToolDefinition[], names: readonly ToolName[]): ToolSpec[] {
  return definitions
    .filter((definition) => names.includes(definition.name))
    .map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: TOOL_SCHEMAS[definition.name],
    }));
}

function expectObject(args: unknown): Record<string, unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new ToolArgumentError("Tool arguments must be a JSON object.");
  }
  return args as Record<string, unknown>;
}

function expectNumber(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ToolArgumentError(`"${key}" must be a number.`);
  }
  return value;
}

function expectText(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new ToolArgumentError(`"${key}" must be a non-empty string.`);
  }
  return value;
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function optionalText(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (!present(value)) return undefined;
  if (typeof value !== "string") throw new ToolArgumentError(`"${key}" must be a string.`);
  return value;
}

/**
 * Validate and return the same object when it is usable. Extra keys are
 * trimmed to the schema so a chatty model cannot smuggle fields through.
 */
export function validateToolArgs(name: string, args: unknown): Record<string, unknown> {
  const input = expectObject(args);
  switch (name) {
    case "getItems":
    case "summarize":
      return { from: expectNumber(input, "from"), to: expectNumber(input, "to") };
    case "findFreeSlots": {
      const clean: Record<string, unknown> = {
        from: expectNumber(input, "from"),
        to: expectNumber(input, "to"),
      };
      if (present(input.durationMin)) {
        const duration = expectNumber(input, "durationMin");
        if (duration <= 0 || duration > 24 * 60) {
          throw new ToolArgumentError('"durationMin" must be between 1 and 1440.');
        }
        clean.durationMin = duration;
      }
      return clean;
    }
    case "finish": {
      const clean: Record<string, unknown> = { summary: expectText(input, "summary") };
      if (present(input.itemIds)) {
        if (
          !Array.isArray(input.itemIds) ||
          input.itemIds.some((id) => typeof id !== "string" && id !== null)
        ) {
          throw new ToolArgumentError('"itemIds" must be an array of strings.');
        }
        clean.itemIds = input.itemIds.filter((id): id is string => typeof id === "string");
      }
      return clean;
    }
    case "createEvent": {
      const start = expectNumber(input, "start");
      const end = expectNumber(input, "end");
      if (end <= start) throw new ToolArgumentError('"end" must be after "start".');
      const clean: Record<string, unknown> = {
        title: expectText(input, "title"),
        start,
        end,
      };
      if (present(input.allDay)) {
        if (typeof input.allDay !== "boolean") {
          throw new ToolArgumentError('"allDay" must be true or false.');
        }
        clean.allDay = input.allDay;
      }
      const location = optionalText(input, "location");
      if (location !== undefined) clean.location = location;
      if (present(input.recurrence)) {
        const recurrence = input.recurrence;
        if (typeof recurrence !== "object" || recurrence === null || Array.isArray(recurrence)) {
          throw new ToolArgumentError('"recurrence" must be an object with an rrule.');
        }
        const rrule = (recurrence as Record<string, unknown>).rrule;
        if (typeof rrule !== "string" || !rrule.trim()) {
          throw new ToolArgumentError('"recurrence.rrule" must be a non-empty string.');
        }
        if (rrule.length > 400) {
          throw new ToolArgumentError('"recurrence.rrule" is too long.');
        }
        clean.recurrence = { rrule: rrule.trim() };
      }
      clean.rationale = requireRationale(input);
      return clean;
    }
    case "createTask": {
      const clean: Record<string, unknown> = { title: expectText(input, "title") };
      clean.rationale = requireRationale(input);
      if (present(input.dueAt)) clean.dueAt = expectNumber(input, "dueAt");
      if (present(input.dueAllDay)) {
        if (typeof input.dueAllDay !== "boolean") {
          throw new ToolArgumentError('"dueAllDay" must be true or false.');
        }
        clean.dueAllDay = input.dueAllDay;
      }
      if (present(input.start)) clean.start = expectNumber(input, "start");
      const location = optionalText(input, "location");
      if (location !== undefined) clean.location = location;
      return clean;
    }
    case "updateItem": {
      const raw = input.patch;
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new ToolArgumentError('"patch" must be an object.');
      }
      const patch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw)) {
        switch (key) {
          case "title":
          case "location": {
            if (typeof value !== "string" || value.length > 500) {
              throw new ToolArgumentError(`"${key}" must be a short string.`);
            }
            patch[key] = value;
            break;
          }
          case "start":
          case "end":
          case "dueAt": {
            if (typeof value !== "number" || !Number.isFinite(value)) {
              throw new ToolArgumentError(`"${key}" must be a timestamp in ms.`);
            }
            patch[key] = value;
            break;
          }
          case "allDay":
          case "dueAllDay": {
            if (typeof value !== "boolean") {
              throw new ToolArgumentError(`"${key}" must be true or false.`);
            }
            patch[key] = value;
            break;
          }
          case "priority": {
            if (typeof value !== "number" || value < 0 || value > 3) {
              throw new ToolArgumentError('"priority" must be between 0 and 3.');
            }
            patch[key] = value;
            break;
          }
          case "estimateMin": {
            if (typeof value !== "number" || value < 0 || value > 100_000) {
              throw new ToolArgumentError('"estimateMin" must be a sane minute count.');
            }
            patch[key] = value;
            break;
          }
          default:
            // Ids, tombstones, types and recurrence are not the model's to edit.
            throw new ToolArgumentError(`"${key}" is not an editable item field.`);
        }
      }
      if (Object.keys(patch).length === 0) {
        throw new ToolArgumentError("That update does not change anything.");
      }
      const clean: Record<string, unknown> = { targetId: expectText(input, "targetId"), patch };
      clean.rationale = requireRationale(input);
      return clean;
    }
    case "completeTask": {
      const clean: Record<string, unknown> = { targetId: expectText(input, "targetId") };
      clean.rationale = requireRationale(input);
      return clean;
    }
    case "askUser": {
      const clean: Record<string, unknown> = { question: expectText(input, "question") };
      if (input.options === null) {
        clean.options = [];
      } else if (present(input.options)) {
        if (
          !Array.isArray(input.options) ||
          input.options.some((option) => typeof option !== "string" && option !== null)
        ) {
          throw new ToolArgumentError('"options" must be an array of strings.');
        }
        clean.options = input.options
          .filter((option): option is string => typeof option === "string")
          .slice(0, 4);
      }
      clean.rationale = requireRationale(input);
      return clean;
    }
    case "addPreference": {
      const clean: Record<string, unknown> = { statement: expectText(input, "statement") };
      clean.rationale = requireRationale(input);
      if (present(input.domain)) {
        if (
          typeof input.domain !== "string" ||
          !["duration", "time_of_day", "scheduling", "email", "other"].includes(input.domain)
        ) {
          throw new ToolArgumentError('"domain" is not a known preference domain.');
        }
        clean.domain = input.domain;
      }
      return clean;
    }
    default:
      throw new ToolArgumentError(`There is no tool called "${name}".`);
  }
}
