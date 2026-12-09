/**
 * Errors the manager's own code raises, shared by the app and the agent so a
 * message written once reads the same on both sides.
 */
export class ManagerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagerError";
  }
}

/** A proposal that cannot be written at all: wrong kind, missing target. */
export class ManagerPlanError extends ManagerError {
  constructor(message: string) {
    super(message);
    this.name = "ManagerPlanError";
  }
}

/** The model endpoint answered, but not with something usable. */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    /** The provider's own machine-readable code, e.g. "output_parse_failed". */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "ModelError";
  }
}

/**
 * True when the provider rejected the model's own tool generation. Groq parses
 * and validates tool calls on its side, so gpt-oss can produce a call (or a
 * closing message) that the provider refuses before Tempo ever sees it.
 */
export function isGenerationFailure(error: unknown): boolean {
  return (
    error instanceof ModelError &&
    (error.code === "output_parse_failed" || error.code === "tool_use_failed")
  );
}

/** A tool argument did not match the local schema. */
export class ToolArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolArgumentError";
  }
}
