import { ModelError } from "./errors";
import type { ToolSpec } from "./validate";

/**
 * A thin OpenAI-compatible chat-completions client. Nothing here assumes a
 * vendor: base URL, model and key are configuration. Tool calls are parsed
 * defensively so one malformed argument becomes a retry, not a crash.
 */

export interface OutboundToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OutboundToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** The raw JSON string, echoed back unchanged when the call is rejected. */
  raw: string;
  parseError: string | null;
}

export interface ModelReply {
  content: string;
  toolCalls: ModelToolCall[];
  tokensIn: number;
  tokensOut: number;
  /** False when the response had no usage block; tests may omit it. */
  usageReported?: boolean;
  finishReason: string;
}

export interface ModelClient {
  readonly model: string;
  complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<ModelReply>;
}

export interface OpenAIClientOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Tests pass a fetch stub; production uses the global. */
  fetchImpl?: typeof fetch;
  /** Hard stop for one completion. */
  timeoutMs?: number;
  temperature?: number;
}

function endpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return `${trimmed}/chat/completions`;
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Groq puts its machine-readable code inside the JSON error body. */
function providerCode(detail: string): string | null {
  try {
    const body = JSON.parse(detail) as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string") return body.error.code;
  } catch {
    // Fall through to the pattern below: a body that is not valid JSON, or one
    // too large to parse here, should still give up a code when it has one.
  }
  const match = /"code"\s*:\s*"([a-z_]+)"/i.exec(detail);
  return match ? match[1] : null;
}

export class OpenAICompatibleClient implements ModelClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly temperature: number;

  constructor(private readonly options: OpenAIClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.temperature = options.temperature ?? 0.2;
  }

  get model(): string {
    return this.options.model;
  }

  async complete(messages: ChatMessage[], tools: ToolSpec[]): Promise<ModelReply> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint(this.options.baseUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify({
          model: this.options.model,
          messages,
          temperature: this.temperature,
          tools: tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
          tool_choice: tools.length > 0 ? "auto" : undefined,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ModelError(
        controller.signal.aborted ? "The model did not answer in time." : `Could not reach the model: ${message}`,
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let body = "";
      try {
        body = await response.text();
      } catch {
        body = "";
      }
      // Read the code before truncating: Groq's message can be longer than the
      // slice shown, and slicing first would turn the JSON into a lossy body.
      const code = providerCode(body);
      const detail = body.slice(0, 1_500);
      throw new ModelError(
        `The model returned ${response.status}${detail ? `: ${detail}` : "."}`,
        response.status,
        code,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ModelError("The model answer was not JSON.");
    }
    return parseCompletion(payload);
  }
}

export function parseCompletion(payload: unknown): ModelReply {
  const body = payload as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
      finish_reason?: string;
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const choice = body.choices?.[0];
  if (!choice?.message) throw new ModelError("The model answer had no message.");
  const message = choice.message;

  const toolCalls: ModelToolCall[] = (message.tool_calls ?? []).map((call, index) => {
    const name = call.function?.name ?? "";
    const raw = call.function?.arguments ?? "";
    let args: Record<string, unknown> = {};
    let parseError: string | null = null;
    try {
      const parsed = JSON.parse(raw || "{}");
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        parseError = "Tool arguments must be a JSON object.";
      } else {
        args = parsed as Record<string, unknown>;
      }
    } catch (error) {
      parseError = `Tool arguments were not JSON: ${(error as Error).message}`;
    }
    return {
      id: call.id || `call_${index}`,
      name,
      arguments: args,
      raw,
      parseError,
    };
  });

  return {
    content: typeof message.content === "string" ? message.content : "",
    toolCalls,
    tokensIn: numberOrZero(body.usage?.prompt_tokens),
    tokensOut: numberOrZero(body.usage?.completion_tokens),
    usageReported: body.usage != null,
    finishReason: choice.finish_reason ?? "",
  };
}
