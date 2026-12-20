import type { ChatRequest, ModelInfo, StreamEvent } from "../core/types.js";

/** Every wire protocol / access route Coast speaks. */
export const PROVIDER_KINDS = [
  "anthropic", // Claude API
  "bedrock", // Claude on Amazon Bedrock
  "vertex", // Claude on Google Vertex AI
  "openai", // OpenAI Responses API
  "azure_openai", // Azure OpenAI deployments
  "openai_compatible", // any Chat Completions server, hosted or local
  "gemini", // Gemini Developer API
  "gemini_vertex", // Gemini on Google Vertex AI
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/**
 * The one interface every provider adapter implements. The CLI never depends on a
 * specific provider; adding one is a new adapter plus a registry entry.
 */
export interface Provider {
  readonly id: string;
  readonly kind: ProviderKind;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  chatStream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<StreamEvent>;
}
