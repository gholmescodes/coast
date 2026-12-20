import {
  type ChatDraft,
  DEFAULT_MODEL,
  DirectClient,
  type ModelClient,
} from "../client/model-client.js";
import type { Config } from "../config/config.js";
import { CoastError, type ErrorClass } from "../core/errors.js";
import type { ModelInfo, ModelRef, StreamEvent } from "../core/types.js";
import { formatModelRef } from "../core/types.js";
import type { Task } from "./catalog.js";
import { composeSystem } from "./prompts.js";
import {
  isPolicy,
  POLICIES,
  type RouteConstraints,
  type RouteDecision,
  type Router,
} from "./router.js";
import { buildRouter } from "./setup.js";

/** The pseudo-provider for routed requests: `auto` or `auto/<policy>`. */
export const AUTO = "auto";

/** A chat draft plus optional limits on what the router may pick. */
export type RoutedDraft = ChatDraft & { routing?: RouteConstraints };

/** Failures worth moving to the next model for, when nothing has been streamed yet. */
const FALL_THROUGH: ReadonlySet<ErrorClass> = new Set([
  "rate_limited",
  "unavailable",
  "timeout",
  "connection",
  "auth",
  "unsupported",
  "context_too_long",
]);

export type RoutedClientOptions = {
  direct?: ModelClient;
  router?: Router;
  /** Called with every routing decision (the gateway logs and returns it). */
  onDecision?: (decision: RouteDecision) => void;
};

/**
 * The API layer's request path: route (for `auto`), inject system prompts, call the
 * model, and fall back to the next model on failures that a different model can fix.
 * Implements ModelClient, so the CLI and the gateway use it the same way.
 */
export class RoutedClient implements ModelClient {
  readonly router: Router;
  private readonly direct: ModelClient;

  constructor(
    private readonly config: Config,
    private readonly options: RoutedClientOptions = {},
  ) {
    this.direct = options.direct ?? new DirectClient(config);
    this.router = options.router ?? buildRouter(config);
  }

  resolve(selector: string | undefined): ModelRef {
    const raw = selector ?? this.config.default_model ?? DEFAULT_MODEL;
    const value = this.config.aliases[raw] ?? raw;
    if (value === AUTO || value.startsWith(`${AUTO}/`)) {
      const policy = value.slice(AUTO.length + 1) || this.config.router?.policy || "balanced";
      if (!isPolicy(policy)) {
        throw new CoastError(
          "invalid_request",
          `Unknown routing policy "${policy}". Use one of: ${POLICIES.join(", ")}.`,
        );
      }
      return { provider: AUTO, model: policy };
    }
    return this.direct.resolve(value);
  }

  async *stream(
    ref: ModelRef,
    routedDraft: RoutedDraft,
    signal?: AbortSignal,
  ): AsyncIterable<StreamEvent> {
    const { routing, ...draft } = routedDraft;
    if (ref.provider !== AUTO) {
      yield* this.direct.stream(ref, this.withPrompts(draft, undefined), signal);
      return;
    }

    const policy = isPolicy(ref.model) ? ref.model : "balanced";
    const decision = this.router.route({
      messages: draft.messages,
      ...(draft.system ? { system: draft.system } : {}),
      policy,
      ...(routing ? { constraints: routing } : {}),
    });
    this.options.onDecision?.(decision);
    yield {
      type: "route",
      model: decision.model,
      reasons: decision.reasons,
      elapsedMs: decision.elapsedMs,
    };

    const candidates = [decision.model, ...decision.fallbacks];
    const request = this.withPrompts(draft, decision.classification.task);
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i] as ModelRef;
      let streamed = false;
      try {
        for await (const event of this.direct.stream(candidate, request, signal)) {
          if (event.type === "text" || event.type === "reasoning") streamed = true;
          yield event;
        }
        return;
      } catch (error) {
        const next = candidates[i + 1];
        const canFallBack =
          error instanceof CoastError && FALL_THROUGH.has(error.class) && !streamed && next;
        if (!canFallBack) throw error;
        yield {
          type: "route",
          model: next,
          fallbackFrom: candidate,
          reasons: [`${formatModelRef(candidate)} failed (${error.class}): ${error.message}`],
        };
      }
    }
  }

  models(provider?: string, signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.direct.models(provider, signal);
  }

  private withPrompts(draft: ChatDraft, task: Task | undefined): ChatDraft {
    const system = composeSystem(this.config.prompts, task, draft.system);
    const { system: _ignored, ...rest } = draft;
    return system ? { ...rest, system } : rest;
  }
}
