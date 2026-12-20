import type { Config } from "../config/config.js";
import type {
  ChatRequest,
  ModelInfo,
  ModelRef,
  SamplingParams,
  StreamEvent,
} from "../core/types.js";
import { parseModelRef } from "../core/types.js";
import { createProvider } from "../providers/factory.js";
import type { Provider } from "../providers/provider.js";

export { createProvider };

export const DEFAULT_MODEL = "anthropic/claude-opus-5-5";

/** A request before a model is chosen. */
export type ChatDraft = Omit<ChatRequest, "model" | "params"> & { params?: SamplingParams };

/**
 * The seam between the CLI and models. Phase 1: DirectClient (one provider per request).
 * Phase 2: a router implements this same interface; Phase 3: a gateway client.
 */
export interface ModelClient {
  resolve(selector: string | undefined): ModelRef;
  stream(ref: ModelRef, draft: ChatDraft, signal?: AbortSignal): AsyncIterable<StreamEvent>;
  models(provider?: string, signal?: AbortSignal): Promise<ModelInfo[]>;
}

export type ProviderFactory = (id: string, config: Config) => Provider;

export class DirectClient implements ModelClient {
  private readonly providers = new Map<string, Provider>();

  constructor(
    private readonly config: Config,
    private readonly factory: ProviderFactory = createProvider,
  ) {}

  resolve(selector: string | undefined): ModelRef {
    const value = selector ?? this.config.default_model ?? DEFAULT_MODEL;
    return parseModelRef(this.config.aliases[value] ?? value);
  }

  stream(ref: ModelRef, draft: ChatDraft, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const provider = this.provider(ref.provider);
    const request: ChatRequest = { ...draft, model: ref, params: draft.params ?? {} };
    return provider.chatStream(request, signal);
  }

  async models(provider = "anthropic", signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.provider(provider).listModels(signal);
  }

  private provider(id: string): Provider {
    let provider = this.providers.get(id);
    if (!provider) {
      provider = this.factory(id, this.config);
      this.providers.set(id, provider);
    }
    return provider;
  }
}
