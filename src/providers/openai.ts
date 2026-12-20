import OpenAI from "openai";
import { CoastError } from "../core/errors.js";
import type { ChatRequest, FinishReason, ModelInfo, StreamEvent, Usage } from "../core/types.js";
import { errorFromStatus, isAbortError, joinText } from "./http-errors.js";
import type { Provider, ProviderKind } from "./provider.js";

/** OpenAI reasoning models, which accept `reasoning: { summary }` on the Responses API. */
const OPENAI_REASONING = /^(o[1-9]|gpt-5(?!-chat)|codex)/;

type ClientOptions = {
  id: string;
  /** Shown in errors, e.g. "Groq". */
  label: string;
  client: OpenAI;
  /** Hint added to 401 errors, e.g. "Set GROQ_API_KEY.". */
  authHint?: string;
};

/**
 * OpenAI itself, through the Responses API: the API OpenAI builds new features on,
 * and the only one that streams reasoning summaries.
 */
export class OpenAIResponsesProvider implements Provider {
  readonly id: string;
  readonly kind: ProviderKind = "openai";
  private readonly options: ClientOptions;

  constructor(options: ClientOptions) {
    this.id = options.id;
    this.options = options;
  }

  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return listOpenAIModels(this.options, signal);
  }

  async *chatStream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const { client } = this.options;
    try {
      const stream = await client.responses.create(
        buildResponsesParams(request),
        signal ? { signal } : {},
      );
      let refused = false;
      for await (const event of stream) {
        switch (event.type) {
          case "response.created":
            yield {
              type: "start",
              id: event.response.id,
              model: { provider: this.id, model: event.response.model },
            };
            break;
          case "response.output_text.delta":
            yield { type: "text", text: event.delta };
            break;
          case "response.reasoning_summary_text.delta":
          case "response.reasoning_text.delta":
            yield { type: "reasoning", text: event.delta };
            break;
          case "response.refusal.delta":
            refused = true;
            yield { type: "text", text: event.delta };
            break;
          case "response.completed":
          case "response.incomplete": {
            const usage = event.response.usage;
            if (usage) {
              yield {
                type: "usage",
                usage: {
                  inputTokens: usage.input_tokens,
                  outputTokens: usage.output_tokens,
                  cacheReadTokens: usage.input_tokens_details?.cached_tokens ?? 0,
                },
              };
            }
            const reason = event.response.incomplete_details?.reason;
            yield {
              type: "finish",
              reason: refused
                ? "refusal"
                : event.type === "response.completed"
                  ? "stop"
                  : reason === "max_output_tokens"
                    ? "length"
                    : reason === "content_filter"
                      ? "refusal"
                      : "other",
            };
            break;
          }
          case "response.failed": {
            const failure = event.response.error;
            throw streamError(
              failure?.code ?? null,
              failure?.message ?? "request failed",
              this.options,
            );
          }
          case "error":
            throw streamError(event.code, event.message, this.options);
        }
      }
      // Some SDKs end the stream quietly on abort; make cancellation explicit.
      if (signal?.aborted) throw new CoastError("cancelled", "Cancelled.", { provider: this.id });
    } catch (error) {
      throw toCoastError(error, this.options);
    }
  }
}

export function buildResponsesParams(
  request: ChatRequest,
): OpenAI.Responses.ResponseCreateParamsStreaming {
  const model = request.model.model;
  const params: OpenAI.Responses.ResponseCreateParamsStreaming = {
    model,
    stream: true,
    store: false,
    input: request.messages.map((message) => ({
      role: message.role,
      content: joinText(message.content),
    })),
  };
  if (request.system) params.instructions = request.system;
  if (request.params.maxTokens !== undefined) params.max_output_tokens = request.params.maxTokens;
  if (request.params.temperature !== undefined) params.temperature = request.params.temperature;
  if (request.params.topP !== undefined) params.top_p = request.params.topP;
  if (OPENAI_REASONING.test(model)) params.reasoning = { summary: "auto" };
  const extra = request.extensions?.openai;
  if (extra && typeof extra === "object") Object.assign(params, extra);
  return params;
}

/**
 * Chat Completions: the de facto standard every OpenAI-compatible server speaks
 * (OpenRouter, Groq, Together, DeepSeek, xAI, Mistral, Ollama, LM Studio, vLLM, ...),
 * and Azure OpenAI deployments.
 */
export class ChatCompletionsProvider implements Provider {
  readonly id: string;
  readonly kind: ProviderKind;
  private readonly options: ClientOptions & { canListModels: boolean; extensionKey: string };

  constructor(
    options: ClientOptions & {
      kind?: ProviderKind;
      canListModels?: boolean;
      extensionKey?: string;
    },
  ) {
    this.id = options.id;
    this.kind = options.kind ?? "openai_compatible";
    this.options = {
      ...options,
      canListModels: options.canListModels ?? true,
      extensionKey: options.extensionKey ?? this.id,
    };
  }

  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (!this.options.canListModels) {
      return Promise.reject(
        new CoastError(
          "unsupported",
          `${this.options.label} cannot list models through its API. Use the deployment name as the model, e.g. ${this.id}/my-deployment.`,
          { provider: this.id },
        ),
      );
    }
    return listOpenAIModels(this.options, signal);
  }

  async *chatStream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const { client } = this.options;
    try {
      const params = buildChatParams(
        request,
        this.options.extensionKey,
        this.kind === "azure_openai",
      );
      const stream = await client.chat.completions.create(params, signal ? { signal } : {});
      let started = false;
      let finish: FinishReason = "other";
      let refused = false;
      let usage: Usage | undefined;
      for await (const chunk of stream) {
        if (!started) {
          started = true;
          yield {
            type: "start",
            id: chunk.id ?? "",
            model: { provider: this.id, model: chunk.model || request.model.model },
          };
        }
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
            cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          };
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        // Not in OpenAI's schema, but how DeepSeek, vLLM, OpenRouter and Ollama stream reasoning.
        const delta = choice.delta as typeof choice.delta & {
          reasoning_content?: string | null;
          reasoning?: string | null;
        };
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (reasoning) yield { type: "reasoning", text: reasoning };
        if (delta?.content) yield { type: "text", text: delta.content };
        if (delta?.refusal) {
          refused = true;
          yield { type: "text", text: delta.refusal };
        }
        if (choice.finish_reason) finish = mapFinishReason(choice.finish_reason);
      }
      if (signal?.aborted) throw new CoastError("cancelled", "Cancelled.", { provider: this.id });
      if (usage) yield { type: "usage", usage };
      yield { type: "finish", reason: refused ? "refusal" : finish };
    } catch (error) {
      throw toCoastError(error, this.options);
    }
  }
}

export function buildChatParams(
  request: ChatRequest,
  extensionKey: string,
  newTokenParam = false,
): OpenAI.Chat.ChatCompletionCreateParamsStreaming {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
  if (request.system) messages.push({ role: "system", content: request.system });
  for (const message of request.messages) {
    messages.push({ role: message.role, content: joinText(message.content) });
  }
  const params: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
    model: request.model.model,
    stream: true,
    stream_options: { include_usage: true },
    messages,
  };
  const { maxTokens, temperature, topP, stop } = request.params;
  if (maxTokens !== undefined) {
    if (newTokenParam) params.max_completion_tokens = maxTokens;
    else params.max_tokens = maxTokens;
  }
  if (temperature !== undefined) params.temperature = temperature;
  if (topP !== undefined) params.top_p = topP;
  if (stop?.length) params.stop = stop;
  const extra = request.extensions?.[extensionKey];
  if (extra && typeof extra === "object") Object.assign(params, extra);
  return params;
}

function mapFinishReason(reason: string): FinishReason {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "content_filter":
      return "refusal";
    case "tool_calls":
    case "function_call":
      return "tool_use";
    default:
      return "other";
  }
}

async function listOpenAIModels(
  options: ClientOptions,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  try {
    const models: ModelInfo[] = [];
    for await (const model of options.client.models.list(signal ? { signal } : {})) {
      const extra = model as typeof model & { context_length?: number; name?: string };
      models.push({
        ref: { provider: options.id, model: model.id },
        ...(extra.name ? { displayName: extra.name } : {}),
        ...(extra.context_length ? { contextWindow: extra.context_length } : {}),
      });
    }
    return models.sort((a, b) => a.ref.model.localeCompare(b.ref.model));
  } catch (error) {
    throw toCoastError(error, options);
  }
}

function streamError(
  code: string | null,
  message: string,
  options: Omit<ClientOptions, "client">,
): CoastError {
  const opts = { provider: options.id };
  if (code === "rate_limit_exceeded") {
    return new CoastError("rate_limited", `${options.label} rate limit: ${message}`, opts);
  }
  if (code === "server_error") {
    return new CoastError("unavailable", `${options.label} error: ${message}`, opts);
  }
  if (code && /policy|content/.test(code)) {
    return new CoastError("content_filtered", message, opts);
  }
  if (code === "context_length_exceeded") {
    return new CoastError("context_too_long", message, opts);
  }
  return new CoastError("invalid_request", `${options.label}: ${message}`, opts);
}

export function toCoastError(error: unknown, options: Omit<ClientOptions, "client">): CoastError {
  if (error instanceof CoastError) return error;
  const opts = { provider: options.id, cause: error };
  if (error instanceof OpenAI.APIUserAbortError || isAbortError(error)) {
    return new CoastError("cancelled", "Cancelled.", opts);
  }
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return new CoastError("timeout", `${options.label} did not respond in time.`, opts);
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return new CoastError(
      "connection",
      `Could not reach ${options.label}. Check your network, or that the server is running.`,
      opts,
    );
  }
  if (error instanceof OpenAI.APIError) {
    const body = error.error as { message?: string; code?: string } | undefined;
    const message = body?.message ?? error.message;
    if (error.status === undefined) return streamError(body?.code ?? null, message, options);
    const retryAfter = Number(error.headers?.get("retry-after"));
    return errorFromStatus(error.status, message, options.id, options.label, {
      cause: error,
      retryAfterSeconds: retryAfter,
      ...(options.authHint ? { authHint: options.authHint } : {}),
    });
  }
  if (error instanceof OpenAI.OpenAIError) {
    return new CoastError("auth", `${options.label}: ${error.message}`, opts);
  }
  return new CoastError(
    "unavailable",
    `Unexpected error from ${options.label}: ${String(error)}`,
    opts,
  );
}
