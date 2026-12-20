import { ApiError, type GenerateContentConfig, type GoogleGenAI } from "@google/genai";
import { CoastError } from "../core/errors.js";
import type { ChatRequest, FinishReason, ModelInfo, StreamEvent } from "../core/types.js";
import { errorFromStatus, isAbortError, joinText } from "./http-errors.js";
import type { Provider, ProviderKind } from "./provider.js";

/** Gemini models that think and can stream thought summaries. */
const THINKING = /gemini-(2\.5|[3-9])/;

export type GeminiOptions = {
  id: string;
  label: string;
  client: GoogleGenAI;
  kind?: ProviderKind;
  authHint?: string;
};

/** Google Gemini, through the Gemini Developer API or Vertex AI (same SDK, different auth). */
export class GeminiProvider implements Provider {
  readonly id: string;
  readonly kind: ProviderKind;
  private readonly options: GeminiOptions;

  constructor(options: GeminiOptions) {
    this.id = options.id;
    this.kind = options.kind ?? "gemini";
    this.options = options;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    try {
      const pager = await this.options.client.models.list({
        config: signal ? { abortSignal: signal } : {},
      });
      const models: ModelInfo[] = [];
      for await (const model of pager) {
        if (!model.name) continue;
        if (model.supportedActions && !model.supportedActions.includes("generateContent")) continue;
        models.push({
          ref: {
            provider: this.id,
            model: model.name.replace(/^(publishers\/google\/)?models\//, ""),
          },
          ...(model.displayName ? { displayName: model.displayName } : {}),
          ...(model.inputTokenLimit ? { contextWindow: model.inputTokenLimit } : {}),
        });
      }
      return models;
    } catch (error) {
      throw this.toCoastError(error);
    }
  }

  async *chatStream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    try {
      const stream = await this.options.client.models.generateContentStream({
        model: request.model.model,
        contents: request.messages.map((message) => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: joinText(message.content) }],
        })),
        config: buildGeminiConfig(request, signal),
      });

      let started = false;
      let finish: FinishReason = "other";
      let usage: { input: number; output: number; cached: number } | undefined;
      for await (const chunk of stream) {
        if (!started) {
          started = true;
          yield {
            type: "start",
            id: chunk.responseId ?? "",
            model: { provider: this.id, model: chunk.modelVersion ?? request.model.model },
          };
        }
        if (chunk.promptFeedback?.blockReason) finish = "refusal";
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          if (!part.text) continue;
          yield part.thought
            ? { type: "reasoning", text: part.text }
            : { type: "text", text: part.text };
        }
        if (candidate?.finishReason) finish = mapFinishReason(candidate.finishReason);
        const meta = chunk.usageMetadata;
        if (meta) {
          usage = {
            input: meta.promptTokenCount ?? 0,
            // Thinking tokens are billed as output, so count them as output.
            output: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
            cached: meta.cachedContentTokenCount ?? 0,
          };
        }
      }
      if (signal?.aborted) throw new CoastError("cancelled", "Cancelled.", { provider: this.id });
      if (usage) {
        yield {
          type: "usage",
          usage: {
            inputTokens: usage.input,
            outputTokens: usage.output,
            cacheReadTokens: usage.cached,
          },
        };
      }
      yield { type: "finish", reason: finish };
    } catch (error) {
      throw this.toCoastError(error);
    }
  }

  private toCoastError(error: unknown): CoastError {
    return geminiError(error, this.options);
  }
}

export function buildGeminiConfig(
  request: ChatRequest,
  signal?: AbortSignal,
): GenerateContentConfig {
  const config: GenerateContentConfig = {};
  if (signal) config.abortSignal = signal;
  if (request.system) config.systemInstruction = request.system;
  const { maxTokens, temperature, topP, stop } = request.params;
  if (maxTokens !== undefined) config.maxOutputTokens = maxTokens;
  if (temperature !== undefined) config.temperature = temperature;
  if (topP !== undefined) config.topP = topP;
  if (stop?.length) config.stopSequences = stop;
  if (THINKING.test(request.model.model)) config.thinkingConfig = { includeThoughts: true };
  const extra = request.extensions?.gemini;
  if (extra && typeof extra === "object") Object.assign(config, extra);
  return config;
}

function mapFinishReason(reason: string): FinishReason {
  switch (reason) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return "refusal";
    case "MALFORMED_FUNCTION_CALL":
    case "UNEXPECTED_TOOL_CALL":
      return "tool_use";
    default:
      return "other";
  }
}

export function geminiError(
  error: unknown,
  options: { id: string; label: string; authHint?: string },
): CoastError {
  if (error instanceof CoastError) return error;
  const opts = { provider: options.id, cause: error };
  if (isAbortError(error)) return new CoastError("cancelled", "Cancelled.", opts);
  if (error instanceof ApiError) {
    const message = extractMessage(error.message);
    // Gemini answers a bad API key with 400 API_KEY_INVALID, not 401.
    const status = /API_KEY_INVALID|API key not valid/i.test(error.message) ? 401 : error.status;
    return errorFromStatus(status, message, options.id, options.label, {
      cause: error,
      ...(options.authHint ? { authHint: options.authHint } : {}),
    });
  }
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    return new CoastError(
      "connection",
      `Could not reach ${options.label}. Check your network.`,
      opts,
    );
  }
  if (error instanceof Error && /credential|api key|authenticat|project/i.test(error.message)) {
    return new CoastError("auth", `${options.label}: ${error.message}`, opts);
  }
  return new CoastError(
    "unavailable",
    `Unexpected error from ${options.label}: ${String(error)}`,
    opts,
  );
}

/** ApiError messages embed the JSON body; pull out its message when there is one. */
function extractMessage(raw: string): string {
  const start = raw.indexOf("{");
  if (start < 0) return raw;
  try {
    const body = JSON.parse(raw.slice(start)) as { error?: { message?: string } };
    return body.error?.message ?? raw;
  } catch {
    return raw;
  }
}
