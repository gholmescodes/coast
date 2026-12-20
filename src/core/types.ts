import { CoastError } from "./errors.js";

/** A model reference such as `anthropic/claude-sonnet-5-5`. */
export type ModelRef = { provider: string; model: string };

export function parseModelRef(value: string): ModelRef {
  const slash = value.indexOf("/");
  const provider = value.slice(0, slash).trim();
  const model = value.slice(slash + 1).trim();
  if (slash <= 0 || provider === "" || model === "") {
    throw new CoastError(
      "invalid_request",
      `"${value}" is not a model reference. Use provider/model, for example anthropic/claude-sonnet-5-5.`,
    );
  }
  return { provider, model };
}

export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}/${ref.model}`;
}

export type Role = "user" | "assistant";

export type ContentPart = { type: "text"; text: string };

export type Message = { role: Role; content: ContentPart[] };

export type SamplingParams = {
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
};

/** The canonical request every provider adapter translates from. */
export type ChatRequest = {
  model: ModelRef;
  system?: string;
  messages: Message[];
  params: SamplingParams;
  /** Provider-namespaced passthrough, e.g. `{ anthropic: { ... } }`. */
  extensions?: Record<string, unknown>;
};

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

export type FinishReason = "stop" | "length" | "refusal" | "tool_use" | "other";

/** The canonical stream every provider adapter translates to. */
export type StreamEvent =
  /** The router chose a model (or, with `fallbackFrom`, moved on after a failure). */
  | {
      type: "route";
      model: ModelRef;
      reasons: string[];
      elapsedMs?: number;
      fallbackFrom?: ModelRef;
    }
  | { type: "start"; id: string; model: ModelRef }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: FinishReason };

export type ModelInfo = {
  ref: ModelRef;
  displayName?: string;
  contextWindow?: number;
  /** USD per million tokens, when known. Unknown is left undefined, never guessed. */
  pricing?: { input: number; output: number };
};
