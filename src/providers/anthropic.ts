import Anthropic from "@anthropic-ai/sdk";
import { CoastError } from "../core/errors.js";
import type { ChatRequest, FinishReason, ModelInfo, StreamEvent } from "../core/types.js";
import type { Provider, ProviderKind } from "./provider.js";

/** Where Claude is served from. Same Messages API, different auth and endpoints. */
export type AnthropicPlatform = "anthropic" | "bedrock" | "vertex";

export type AnthropicOptions = {
  id?: string;
  platform?: AnthropicPlatform;
  /** Omit to let the SDK resolve credentials (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, `ant auth login`). */
  apiKey?: string;
  baseUrl?: string;
  /** A preconfigured client: tests, or AnthropicBedrock / AnthropicVertex. */
  client?: Anthropic;
};

const PLATFORM: Record<AnthropicPlatform, { kind: ProviderKind; label: string; authHint: string }> =
  {
    anthropic: {
      kind: "anthropic",
      label: "Anthropic",
      authHint: "Set ANTHROPIC_API_KEY or run `ant auth login`.",
    },
    bedrock: {
      kind: "bedrock",
      label: "Amazon Bedrock",
      authHint:
        "Configure AWS credentials (aws configure, AWS_PROFILE, or AWS_BEARER_TOKEN_BEDROCK) and set AWS_REGION.",
    },
    vertex: {
      kind: "vertex",
      label: "Google Vertex AI",
      authHint:
        "Run `gcloud auth application-default login` and set ANTHROPIC_VERTEX_PROJECT_ID and CLOUD_ML_REGION.",
    },
  };

/** Models that accept `thinking: { type: "adaptive" }` (Claude 4.6 and later). */
const ADAPTIVE_THINKING =
  /(^|[./])claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[6-9]|sonnet-4-6)/;

/** Models that take the server-side refusal fallback (`fallbacks: "default"`). */
const REFUSAL_FALLBACK = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const DEFAULT_MAX_TOKENS = 64_000;

export class AnthropicProvider implements Provider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly platform: AnthropicPlatform;
  private readonly client: Anthropic;

  constructor(options: AnthropicOptions = {}) {
    this.platform = options.platform ?? "anthropic";
    this.kind = PLATFORM[this.platform].kind;
    this.id = options.id ?? this.platform;
    this.client =
      options.client ??
      new Anthropic({
        ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
        ...(options.baseUrl === undefined ? {} : { baseURL: options.baseUrl }),
      });
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (this.platform !== "anthropic") {
      throw new CoastError(
        "unsupported",
        `${PLATFORM[this.platform].label} does not list Claude models through this API. See its console for the model IDs enabled in your account.`,
        { provider: this.id },
      );
    }
    try {
      const models: ModelInfo[] = [];
      for await (const model of this.client.models.list({}, signal ? { signal } : {})) {
        models.push({
          ref: { provider: this.id, model: model.id },
          displayName: model.display_name,
          ...(model.max_input_tokens ? { contextWindow: model.max_input_tokens } : {}),
        });
      }
      return models;
    } catch (error) {
      throw toCoastError(error, this.id, this.platform);
    }
  }

  async *chatStream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const model = request.model.model;
    const params = buildParams(request);
    // Server-side fallbacks exist only on the Claude API itself.
    const useFallback = this.platform === "anthropic" && REFUSAL_FALLBACK.test(model);

    let stream: AsyncIterable<Anthropic.Beta.BetaRawMessageStreamEvent>;
    try {
      stream = useFallback
        ? this.client.beta.messages.stream(
            { ...params, betas: [FALLBACK_BETA], fallbacks: "default" },
            signal ? { signal } : {},
          )
        : this.client.beta.messages.stream(params, signal ? { signal } : {});
    } catch (error) {
      throw toCoastError(error, this.id, this.platform);
    }

    let inputTokens = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    try {
      for await (const event of stream) {
        switch (event.type) {
          case "message_start":
            inputTokens = event.message.usage.input_tokens;
            cacheRead = event.message.usage.cache_read_input_tokens ?? 0;
            cacheWrite = event.message.usage.cache_creation_input_tokens ?? 0;
            yield {
              type: "start",
              id: event.message.id,
              model: { provider: this.id, model: event.message.model },
            };
            break;
          case "content_block_delta":
            if (event.delta.type === "text_delta") {
              yield { type: "text", text: event.delta.text };
            } else if (event.delta.type === "thinking_delta") {
              yield { type: "reasoning", text: event.delta.thinking };
            }
            break;
          case "message_delta":
            yield {
              type: "usage",
              usage: {
                inputTokens: event.usage.input_tokens ?? inputTokens,
                outputTokens: event.usage.output_tokens,
                cacheReadTokens: event.usage.cache_read_input_tokens ?? cacheRead,
                cacheWriteTokens: event.usage.cache_creation_input_tokens ?? cacheWrite,
              },
            };
            yield { type: "finish", reason: mapStopReason(event.delta.stop_reason) };
            break;
        }
      }
      if (signal?.aborted) throw new CoastError("cancelled", "Cancelled.", { provider: this.id });
    } catch (error) {
      throw toCoastError(error, this.id, this.platform);
    }
  }
}

export function buildParams(request: ChatRequest): Anthropic.Beta.MessageCreateParamsStreaming {
  const model = request.model.model;
  const params: Anthropic.Beta.MessageCreateParamsStreaming = {
    model,
    stream: true,
    max_tokens: request.params.maxTokens ?? DEFAULT_MAX_TOKENS,
    messages: request.messages.map((message) => ({
      role: message.role,
      content: message.content.map((part) => ({ type: "text" as const, text: part.text })),
    })),
  };
  if (request.system) params.system = request.system;
  if (request.params.stop?.length) params.stop_sequences = request.params.stop;
  if (ADAPTIVE_THINKING.test(model)) {
    // Summarized thinking streams readable reasoning instead of a long silent pause.
    params.thinking = { type: "adaptive", display: "summarized" };
  }
  const extra = request.extensions?.anthropic;
  if (extra && typeof extra === "object") Object.assign(params, extra);
  return params;
}

function mapStopReason(reason: string | null | undefined): FinishReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "refusal":
      return "refusal";
    case "tool_use":
      return "tool_use";
    default:
      return "other";
  }
}

/** Map any SDK error to a classified CoastError. Most specific classes first. */
export function toCoastError(
  error: unknown,
  provider: string,
  platform: AnthropicPlatform = "anthropic",
): CoastError {
  if (error instanceof CoastError) return error;
  const opts = { provider, cause: error };
  const { label, authHint } = PLATFORM[platform];

  if (error instanceof Anthropic.APIUserAbortError) {
    return new CoastError("cancelled", "Cancelled.", opts);
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new CoastError("timeout", `${label} did not respond in time.`, opts);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new CoastError("connection", `Could not reach ${label}. Check your network.`, opts);
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new CoastError("auth", `${label} rejected the credentials. ${authHint}`, opts);
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new CoastError("auth", `${label} denied access: ${apiMessage(error)}`, opts);
  }
  if (error instanceof Anthropic.RateLimitError) {
    const retryAfter = Number(error.headers?.get("retry-after"));
    return new CoastError("rate_limited", `${label} rate limit: ${apiMessage(error)}`, {
      ...opts,
      ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
    });
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new CoastError("invalid_request", `Not found: ${apiMessage(error)}`, opts);
  }
  if (error instanceof Anthropic.BadRequestError) {
    const message = apiMessage(error);
    const errorClass = /prompt is too long|context window/i.test(message)
      ? "context_too_long"
      : "invalid_request";
    return new CoastError(errorClass, message, opts);
  }
  if (
    error instanceof Anthropic.OverloadedError ||
    error instanceof Anthropic.InternalServerError ||
    error instanceof Anthropic.GatewayTimeoutError
  ) {
    return new CoastError("unavailable", `${label} is unavailable: ${apiMessage(error)}`, opts);
  }
  if (error instanceof Anthropic.APIError) {
    // Errors inside a stream arrive with no status; classify by type.
    if (error.type === "rate_limit_error") {
      return new CoastError("rate_limited", `${label} rate limit: ${apiMessage(error)}`, opts);
    }
    if (error.type === "invalid_request_error") {
      return new CoastError("invalid_request", apiMessage(error), opts);
    }
    if (error.type === "authentication_error") {
      return new CoastError("auth", apiMessage(error), opts);
    }
    return new CoastError("unavailable", `${label} error: ${apiMessage(error)}`, opts);
  }
  if (error instanceof Anthropic.AnthropicError) {
    // Raised before any request, e.g. when no credentials can be found.
    return new CoastError(
      "auth",
      platform === "anthropic"
        ? `No Anthropic credentials found. ${authHint}`
        : `${label}: ${(error as Error).message} ${authHint}`,
      opts,
    );
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new CoastError("cancelled", "Cancelled.", opts);
  }
  return new CoastError("unavailable", `Unexpected error: ${String(error)}`, opts);
}

function apiMessage(error: InstanceType<typeof Anthropic.APIError>): string {
  const body = error.error as { error?: { message?: string } } | undefined;
  return body?.error?.message ?? error.message;
}
