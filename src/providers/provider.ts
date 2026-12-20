import type { ChatRequest, ModelInfo, StreamEvent } from "../core/types.js";

export type ProviderKind = "anthropic" | "openai" | "openai_compatible" | "gemini";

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
