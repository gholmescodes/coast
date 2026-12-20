import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ZodType } from "zod";
import type { FinishReason, Message, ModelRef, StreamEvent, Usage } from "../core/types.js";
import { formatModelRef } from "../core/types.js";
import { CATALOG, type ModelProfile } from "../router/catalog.js";
import { estimateTokens } from "../router/classify.js";
import { AUTO, type RoutedClient, type RoutedDraft } from "../router/routed-client.js";
import { isPolicy, type Policy, type Router } from "../router/router.js";
import {
  ApiError,
  cors,
  presentedKey,
  readJson,
  requestId,
  SseWriter,
  securityHeaders,
  sendError,
  sendJson,
  toApiError,
} from "./http.js";
import { RateLimiter } from "./limits.js";
import { type PlanLimits, planLimits } from "./plans.js";
import { playgroundHtml } from "./playground.js";
import {
  type ChatBody,
  cached,
  chatSchema,
  describeIssues,
  type OpenAIChatBody,
  openAIChatSchema,
  type RouteBody,
  routeSchema,
  UNSUPPORTED_OPENAI_FIELDS,
} from "./schemas.js";
import type { ApiKey, Scope, Store, User } from "./store.js";

export type LogEntry = Record<string, string | number | boolean | null | undefined>;

export type GatewayOptions = {
  store: Store;
  client: RoutedClient;
  /** Router that ignores the gateway's own credentials: serves /v1/route (the router product). */
  productRouter?: Router;
  /** Providers the gateway itself can call (for /v1/models). */
  availableProviders?: ReadonlySet<string>;
  corsOrigins?: readonly string[];
  /** Local development: no keys; every request acts as a local "dev" plan user. */
  dev?: boolean;
  log?: (entry: LogEntry) => void;
  now?: () => number;
};

export type Gateway = {
  server: Server;
  /** Stop accepting, let in-flight requests finish for up to `graceMs`, then cut them off. */
  shutdown(graceMs?: number): Promise<void>;
};

type Ctx = {
  id: string;
  started: number;
  user: User;
  key: ApiKey | null;
  limits: PlanLimits;
  log: LogEntry;
};

type Endpoint = {
  method: "GET" | "POST";
  scope: Scope | null;
  handle: (ctx: Ctx, req: IncomingMessage, res: ServerResponse) => Promise<void>;
};

type RouteEvent = Extract<StreamEvent, { type: "route" }>;

const DEV_EMAIL = "local@coast.dev";

const OPENAI_FINISH: Record<FinishReason, string> = {
  stop: "stop",
  length: "length",
  refusal: "content_filter",
  tool_use: "tool_calls",
  other: "stop",
};

/**
 * Coast Gateway: the public API. One pipeline for every request:
 * request id → security headers/CORS → authenticate key → check scope → read and
 * validate the body against the caller's plan → rate limits → route + inject
 * prompts + call the model with fallback → stream back → record usage and log
 * (never the prompt or answer text).
 */
export function createGateway(options: GatewayOptions): Gateway {
  const { store, client } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const productRouter = options.productRouter ?? client.router;
  const limiter = new RateLimiter((userId, since) => store.tokensSince(userId, since), now);
  const active = new Set<AbortController>();
  const chatSchemaFor = cached(chatSchema);
  const openAISchemaFor = cached(openAIChatSchema);
  const routeSchemaFor = cached(routeSchema);
  const catalogById = new Map<string, ModelProfile>(
    [...CATALOG, ...client.router.models].map((m) => [formatModelRef(m.ref), m]),
  );

  let devUser: User | undefined;
  if (options.dev) {
    devUser =
      store.findUser(DEV_EMAIL) ??
      store.createUser({ email: DEV_EMAIL, name: "Local developer", plan: "dev" });
  }

  // ---------------------------------------------------------------- auth

  function authenticate(req: IncomingMessage): { user: User; key: ApiKey | null } {
    if (devUser) return { user: devUser, key: null };
    const secret = presentedKey(req);
    if (!secret) {
      throw new ApiError(
        401,
        "authentication_error",
        "missing_api_key",
        "Send your key as `Authorization: Bearer coast_sk_…`.",
        null,
        { "www-authenticate": 'Bearer realm="coast"' },
      );
    }
    const result = store.verifyKey(secret, now());
    if (!result.ok) {
      const failures = {
        invalid: ["invalid_api_key", 401, "That API key is not valid."],
        revoked: ["revoked_api_key", 401, "That API key has been revoked."],
        expired: ["expired_api_key", 401, "That API key has expired."],
        suspended: ["account_suspended", 403, "This account is suspended."],
      } as const;
      const [code, status, message] = failures[result.reason];
      throw new ApiError(
        status,
        status === 401 ? "authentication_error" : "permission_error",
        code,
        message,
      );
    }
    if (result.key.lastUsedAt === null || now() - result.key.lastUsedAt > 60_000) {
      store.touchKey(result.key.id, now());
    }
    return { user: result.user, key: result.key };
  }

  // ---------------------------------------------------------------- helpers

  function parse<T>(
    schema: ZodType<T>,
    raw: unknown,
    extraCheck?: (raw: Record<string, unknown>) => void,
  ): T {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new ApiError(
        400,
        "invalid_request",
        "invalid_body",
        "Request body must be a JSON object.",
      );
    }
    extraCheck?.(raw as Record<string, unknown>);
    const result = schema.safeParse(raw);
    if (!result.success) {
      const { message, param } = describeIssues(result.error);
      throw new ApiError(400, "invalid_request", "invalid_request_body", message, param);
    }
    return result.data;
  }

  /** Check that the plan allows this model or policy, and work out routing limits. */
  function authorizeModel(
    ctx: Ctx,
    ref: ModelRef,
    routing: { exclude?: string[] | undefined; max_cost_tier?: number | undefined } | undefined,
  ) {
    const { limits } = ctx;
    if (ref.provider === AUTO) {
      if (!(limits.policies as readonly string[]).includes(ref.model)) {
        throw new ApiError(
          403,
          "permission_error",
          "policy_not_on_plan",
          `The "${ref.model}" routing policy is not on the ${limits.label} plan. Allowed: ${limits.policies.join(", ")}.`,
          "model",
        );
      }
    } else {
      if (!limits.explicitModels) {
        throw new ApiError(
          403,
          "permission_error",
          "explicit_model_not_on_plan",
          'Your plan routes automatically; use model "auto".',
          "model",
        );
      }
      const profile = catalogById.get(formatModelRef(ref));
      if (profile && profile.costTier > limits.maxCostTier) {
        throw new ApiError(
          403,
          "permission_error",
          "model_not_on_plan",
          `${formatModelRef(ref)} is not available on the ${limits.label} plan.`,
          "model",
        );
      }
      if (!profile && limits.maxCostTier < 5) {
        throw new ApiError(
          403,
          "permission_error",
          "model_not_on_plan",
          `Only catalog models are available on the ${limits.label} plan (GET /v1/models).`,
          "model",
        );
      }
    }
    return {
      ...(routing?.exclude ? { exclude: routing.exclude } : {}),
      maxCostTier: Math.min(routing?.max_cost_tier ?? limits.maxCostTier, limits.maxCostTier),
    };
  }

  function resolveModel(model: string | undefined, policyOverride?: Policy): ModelRef {
    try {
      const ref = client.resolve(model ?? AUTO);
      if (ref.provider === AUTO && policyOverride) return { provider: AUTO, model: policyOverride };
      return ref;
    } catch (error) {
      throw new ApiError(
        400,
        "invalid_request",
        "invalid_model",
        toApiError(error).message,
        "model",
      );
    }
  }

  function costOf(served: ModelRef | undefined, usage: Usage | undefined): number | null {
    if (!served || !usage) return null;
    const pricing = catalogById.get(formatModelRef(served))?.pricing;
    if (!pricing) return null;
    const usd =
      (usage.inputTokens * pricing.input + usage.outputTokens * pricing.output) / 1_000_000;
    return Math.round(usd * 1e6) / 1e6;
  }

  // ---------------------------------------------------------------- chat core

  type ChatRun = {
    ref: ModelRef;
    draft: RoutedDraft;
    stream: boolean;
    format: "coast" | "openai";
    includeUsage: boolean;
    endUser: string | null;
    metadata?: Record<string, string>;
  };

  async function runChat(
    ctx: Ctx,
    _req: IncomingMessage,
    res: ServerResponse,
    run: ChatRun,
  ): Promise<void> {
    let chars = run.draft.system?.length ?? 0;
    for (const m of run.draft.messages) for (const p of m.content) chars += p.text.length;
    const admitted = limiter.admitChat(ctx.user.id, ctx.limits, estimateTokens(chars));
    if (!admitted.ok) {
      throw new ApiError(
        429,
        "rate_limit_error",
        `rate_limit_${admitted.kind}`,
        admitted.message,
        null,
        admitted.headers,
      );
    }
    for (const [name, value] of Object.entries(admitted.headers)) res.setHeader(name, value);

    const controller = new AbortController();
    active.add(controller);
    // Stop paying for tokens nobody will read.
    const onClose = () => {
      if (!res.writableFinished) controller.abort();
    };
    res.on("close", onClose);

    const routes: RouteEvent[] = [];
    let served: ModelRef | undefined;
    let usage: Usage | undefined;
    let finish: FinishReason | undefined;
    let text = "";
    let reasoning = "";
    let ttft: number | null = null;
    let status = 200;
    let errorClass: string | null = null;
    const created = Math.floor(now() / 1000);
    const openAIId = `chatcmpl-${ctx.id.replace(/^req_/, "")}`;
    const modelName = () => (served ? formatModelRef(served) : formatModelRef(run.ref));

    const track = (event: StreamEvent) => {
      switch (event.type) {
        case "route":
          routes.push(event);
          break;
        case "start":
          served = event.model;
          break;
        case "text":
          ttft ??= performance.now() - ctx.started;
          text += event.text;
          break;
        case "reasoning":
          ttft ??= performance.now() - ctx.started;
          reasoning += event.text;
          break;
        case "usage":
          usage = event.usage;
          break;
        case "finish":
          finish = event.reason;
          break;
      }
    };

    const iterator = client.stream(run.ref, run.draft, controller.signal)[Symbol.asyncIterator]();
    try {
      // Pull until the model starts answering. Failures before that become a real
      // HTTP error status instead of an error inside a 200 stream.
      const early: StreamEvent[] = [];
      for (;;) {
        const step = await iterator.next();
        if (step.done) break;
        early.push(step.value);
        if (step.value.type === "start") break;
      }
      for (const event of early) track(event);
      const headers: Record<string, string> = {
        "x-coast-model": modelName(),
        ...(routes[0] ? { "x-coast-route": formatModelRef(routes[0].model) } : {}),
      };

      if (!run.stream) {
        for (;;) {
          const step = await iterator.next();
          if (step.done) break;
          track(step.value);
        }
        const body =
          run.format === "openai"
            ? {
                id: openAIId,
                object: "chat.completion",
                created,
                model: modelName(),
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: text, refusal: null },
                    logprobs: null,
                    finish_reason: OPENAI_FINISH[finish ?? "other"],
                  },
                ],
                usage: openAIUsage(usage),
              }
            : {
                id: ctx.id,
                object: "chat.response",
                created,
                model: modelName(),
                route: routeSummary(run.ref, routes),
                content: text,
                ...(reasoning ? { reasoning } : {}),
                finish_reason: finish ?? "other",
                usage: coastUsage(usage, costOf(served, usage)),
                ...(run.metadata ? { metadata: run.metadata } : {}),
              };
        sendJson(res, 200, body, headers);
        return;
      }

      const sse = new SseWriter(res, headers);
      const emit = async (event: StreamEvent) => {
        if (run.format === "openai") {
          const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) => ({
            id: openAIId,
            object: "chat.completion.chunk",
            created,
            model: modelName(),
            choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }],
          });
          if (event.type === "start") await sse.send(chunk({ role: "assistant", content: "" }));
          else if (event.type === "text") await sse.send(chunk({ content: event.text }));
          else if (event.type === "finish") await sse.send(chunk({}, OPENAI_FINISH[event.reason]));
          return;
        }
        switch (event.type) {
          case "route":
            await sse.send(
              {
                model: formatModelRef(event.model),
                reasons: event.reasons,
                ...(event.fallbackFrom
                  ? { fallback_from: formatModelRef(event.fallbackFrom) }
                  : {}),
                ...(event.elapsedMs !== undefined ? { elapsed_ms: round3(event.elapsedMs) } : {}),
              },
              "route",
            );
            break;
          case "start":
            await sse.send({ id: ctx.id, model: formatModelRef(event.model) }, "start");
            break;
          case "reasoning":
            await sse.send({ text: event.text }, "reasoning");
            break;
          case "text":
            await sse.send({ text: event.text }, "delta");
            break;
          default:
            break; // usage and finish are reported once, in "done"
        }
      };

      try {
        for (const event of early) await emit(event);
        for (;;) {
          const step = await iterator.next();
          if (step.done) break;
          track(step.value);
          await emit(step.value);
        }
        if (run.format === "openai") {
          if (run.includeUsage) {
            await sse.send({
              id: openAIId,
              object: "chat.completion.chunk",
              created,
              model: modelName(),
              choices: [],
              usage: openAIUsage(usage),
            });
          }
          await sse.send("[DONE]");
        } else {
          await sse.send(
            {
              id: ctx.id,
              finish_reason: finish ?? "other",
              usage: coastUsage(usage, costOf(served, usage)),
            },
            "done",
          );
        }
      } catch (error) {
        // Headers are sent: report the failure inside the stream.
        const e = toApiError(error);
        status = e.status;
        errorClass = e.code;
        const body = {
          error: {
            type: e.type,
            code: e.code,
            message: e.message,
            param: null,
            request_id: ctx.id,
          },
        };
        await sse.send(body, run.format === "openai" ? undefined : "error");
      } finally {
        sse.close();
      }
    } catch (error) {
      const e = toApiError(error);
      status = e.status;
      errorClass = e.code;
      throw e;
    } finally {
      res.off("close", onClose);
      active.delete(controller);
      admitted.release();
      limiter.charge(
        ctx.user.id,
        ctx.limits,
        (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
      );
      if (controller.signal.aborted && status === 200) {
        status = 499;
        errorClass = "client_closed";
      }
      store.recordUsage({
        requestId: ctx.id,
        userId: ctx.user.id,
        keyId: ctx.key?.id ?? null,
        endpoint: run.format === "openai" ? "chat.completions" : "chat",
        requestedModel: formatModelRef(run.ref),
        servedModel: served ? formatModelRef(served) : null,
        policy: run.ref.provider === AUTO ? run.ref.model : null,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        costUsd: costOf(served, usage),
        latencyMs: round3(performance.now() - ctx.started),
        ttftMs: ttft === null ? null : round3(ttft),
        status,
        errorClass,
        endUser: run.endUser,
        createdAt: now(),
      });
      Object.assign(ctx.log, {
        model: modelName(),
        fallbacks: routes.filter((r) => r.fallbackFrom).length,
        input_tokens: usage?.inputTokens ?? 0,
        output_tokens: usage?.outputTokens ?? 0,
        ttft_ms: ttft === null ? null : Math.round(ttft),
        stream: run.stream,
      });
    }
  }

  function samplingParams(body: {
    max_tokens?: number | undefined;
    temperature?: number | undefined;
    top_p?: number | undefined;
    stop?: string[] | undefined;
  }) {
    return {
      ...(body.max_tokens ? { maxTokens: body.max_tokens } : {}),
      ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
      ...(body.top_p !== undefined ? { topP: body.top_p } : {}),
      ...(body.stop ? { stop: body.stop } : {}),
    };
  }

  function rateLimited(admitted: Extract<ReturnType<RateLimiter["admitRoute"]>, { ok: false }>) {
    return new ApiError(
      429,
      "rate_limit_error",
      `rate_limit_${admitted.kind}`,
      admitted.message,
      null,
      admitted.headers,
    );
  }

  // ---------------------------------------------------------------- endpoints

  const endpoints: Record<string, Endpoint[]> = {
    "/v1/chat": [
      {
        method: "POST",
        scope: "chat",
        handle: async (ctx, req, res) => {
          const raw = await readJson(req, ctx.limits.maxBodyBytes);
          const body: ChatBody = parse(chatSchemaFor(ctx.limits), raw);
          const ref = resolveModel(body.model, body.routing?.policy);
          const routing = authorizeModel(ctx, ref, body.routing);
          await runChat(ctx, req, res, {
            ref,
            draft: {
              messages: body.messages.map(toMessage),
              ...(body.system ? { system: body.system } : {}),
              params: samplingParams(body),
              routing,
            },
            stream: body.stream ?? false,
            format: "coast",
            includeUsage: true,
            endUser: body.user ?? null,
            ...(body.metadata ? { metadata: body.metadata } : {}),
          });
        },
      },
    ],

    "/v1/chat/completions": [
      {
        method: "POST",
        scope: "chat",
        handle: async (ctx, req, res) => {
          const raw = await readJson(req, ctx.limits.maxBodyBytes);
          const body: OpenAIChatBody = parse(openAISchemaFor(ctx.limits), raw, (fields) => {
            for (const name of Object.keys(fields)) {
              const why = UNSUPPORTED_OPENAI_FIELDS[name];
              if (why) {
                throw new ApiError(
                  400,
                  "invalid_request",
                  "unsupported_parameter",
                  `"${name}": ${why}.`,
                  name,
                );
              }
            }
          });
          const ref = resolveModel(body.model);
          const routing = authorizeModel(ctx, ref, undefined);
          const system = body.messages
            .filter((m) => m.role === "system" || m.role === "developer")
            .map((m) => textOf(m.content))
            .join("\n\n");
          if (system.length > ctx.limits.maxSystemChars) {
            throw new ApiError(
              400,
              "invalid_request",
              "invalid_request_body",
              `system messages exceed ${ctx.limits.maxSystemChars} characters`,
              "messages",
            );
          }
          const turns = body.messages.flatMap((m) =>
            m.role === "user" || m.role === "assistant"
              ? [toMessage({ role: m.role, content: m.content })]
              : [],
          );
          const stop =
            body.stop === undefined
              ? undefined
              : Array.isArray(body.stop)
                ? body.stop
                : [body.stop];
          await runChat(ctx, req, res, {
            ref,
            draft: {
              messages: turns,
              ...(system ? { system } : {}),
              params: samplingParams({
                max_tokens: body.max_completion_tokens ?? body.max_tokens,
                temperature: body.temperature,
                top_p: body.top_p,
                stop,
              }),
              routing,
            },
            stream: body.stream ?? false,
            format: "openai",
            includeUsage: body.stream_options?.include_usage ?? false,
            endUser: body.user ?? null,
          });
        },
      },
    ],

    "/v1/route": [
      {
        method: "POST",
        scope: "route",
        handle: async (ctx, req, res) => {
          const raw = await readJson(req, ctx.limits.maxBodyBytes);
          const body: RouteBody = parse(routeSchemaFor(ctx.limits), raw);
          const policy = body.routing?.policy ?? "balanced";
          if (!(ctx.limits.policies as readonly string[]).includes(policy)) {
            throw new ApiError(
              403,
              "permission_error",
              "policy_not_on_plan",
              `The "${policy}" policy is not on the ${ctx.limits.label} plan.`,
              "routing.policy",
            );
          }
          const admitted = limiter.admitRoute(ctx.user.id, ctx.limits);
          if (!admitted.ok) throw rateLimited(admitted);
          const messages: Message[] = body.messages
            ? body.messages.map(toMessage)
            : [{ role: "user", content: [{ type: "text", text: body.prompt ?? "" }] }];
          let decision: ReturnType<Router["route"]>;
          try {
            decision = productRouter.route({
              messages,
              ...(body.system ? { system: body.system } : {}),
              policy,
              constraints: {
                ...(body.routing?.exclude ? { exclude: body.routing.exclude } : {}),
                maxCostTier: Math.min(
                  body.routing?.max_cost_tier ?? ctx.limits.maxCostTier,
                  ctx.limits.maxCostTier,
                ),
                ...(body.providers ? { providers: body.providers } : {}),
              },
            });
          } catch (error) {
            throw new ApiError(
              422,
              "invalid_request",
              "no_model_available",
              toApiError(error).message,
            );
          }
          const c = decision.classification;
          store.recordUsage({
            requestId: ctx.id,
            userId: ctx.user.id,
            keyId: ctx.key?.id ?? null,
            endpoint: "route",
            requestedModel: null,
            servedModel: formatModelRef(decision.model),
            policy,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            costUsd: null,
            latencyMs: round3(performance.now() - ctx.started),
            ttftMs: null,
            status: 200,
            errorClass: null,
            endUser: null,
            createdAt: now(),
          });
          ctx.log.model = formatModelRef(decision.model);
          sendJson(
            res,
            200,
            {
              id: ctx.id,
              object: "route.decision",
              model: formatModelRef(decision.model),
              fallbacks: decision.fallbacks.map(formatModelRef),
              policy,
              classification: {
                task: c.task,
                secondary: c.secondary ?? null,
                complexity: c.complexity,
                confidence: c.confidence,
                estimated_tokens: c.estimatedTokens,
                needs_reasoning: c.needsReasoning,
                wants_speed: c.wantsSpeed,
                sensitive: c.sensitive,
                signals: c.signals,
              },
              reasons: decision.reasons,
              elapsed_ms: round3(decision.elapsedMs),
              ...(body.explain
                ? {
                    ranked: decision.ranked.map((r) => ({
                      model: formatModelRef(r.profile.ref),
                      label: r.profile.label,
                      score: r.score,
                      breakdown: r.breakdown,
                    })),
                    skipped: decision.skipped.map((s) => ({
                      model: formatModelRef(s.ref),
                      reason: s.reason,
                    })),
                  }
                : {}),
            },
            admitted.headers,
          );
        },
      },
    ],

    "/v1/models": [
      {
        method: "GET",
        scope: "models",
        handle: async (ctx, _req, res) => {
          const available = options.availableProviders;
          sendJson(res, 200, {
            object: "list",
            data: client.router.models.map((m) => ({
              id: formatModelRef(m.ref),
              object: "model",
              label: m.label,
              provider: m.ref.provider,
              context_window: m.contextWindow,
              strengths: m.strengths,
              cost_tier: m.costTier,
              speed_tier: m.speedTier,
              reasoning: m.reasoning,
              local: Boolean(m.local),
              pricing_per_mtok: m.pricing ?? null,
              available: available ? available.has(m.ref.provider) : null,
              allowed_on_plan: m.costTier <= ctx.limits.maxCostTier,
            })),
          });
        },
      },
    ],

    "/v1/usage": [
      {
        method: "GET",
        scope: "usage",
        handle: async (ctx, req, res) => {
          const params = new URL(req.url ?? "/", "http://x").searchParams;
          for (const name of params.keys()) {
            if (name !== "days" && name !== "group_by") {
              throw new ApiError(
                400,
                "invalid_request",
                "unknown_parameter",
                `Unknown query parameter "${name}".`,
                name,
              );
            }
          }
          const days = Number(params.get("days") ?? "7");
          if (!Number.isInteger(days) || days < 1 || days > 90) {
            throw new ApiError(
              400,
              "invalid_request",
              "invalid_parameter",
              "days must be a whole number from 1 to 90.",
              "days",
            );
          }
          const groupBy = params.get("group_by") ?? "day";
          if (groupBy !== "day" && groupBy !== "model") {
            throw new ApiError(
              400,
              "invalid_request",
              "invalid_parameter",
              "group_by must be day or model.",
              "group_by",
            );
          }
          const since = now() - days * 86_400_000;
          const rows = store.usageSummary({ userId: ctx.user.id, since, groupBy });
          const totals = { requests: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, errors: 0 };
          for (const r of rows) {
            totals.requests += r.requests;
            totals.input_tokens += r.inputTokens;
            totals.output_tokens += r.outputTokens;
            totals.cost_usd += r.costUsd;
            totals.errors += r.errors;
          }
          totals.cost_usd = Math.round(totals.cost_usd * 1e6) / 1e6;
          sendJson(res, 200, {
            object: "usage",
            since: new Date(since).toISOString(),
            group_by: groupBy,
            data: rows.map((r) => ({
              [groupBy]: r.bucket,
              requests: r.requests,
              input_tokens: r.inputTokens,
              output_tokens: r.outputTokens,
              cost_usd: r.costUsd,
              errors: r.errors,
            })),
            totals,
          });
        },
      },
    ],

    "/v1/me": [
      {
        method: "GET",
        scope: null,
        handle: async (ctx, _req, res) => {
          const l = ctx.limits;
          sendJson(res, 200, {
            object: "account",
            user: {
              id: ctx.user.id,
              email: ctx.user.email,
              name: ctx.user.name,
              plan: ctx.user.plan,
              status: ctx.user.status,
            },
            key: ctx.key
              ? {
                  id: ctx.key.id,
                  name: ctx.key.name,
                  display: ctx.key.display,
                  scopes: ctx.key.scopes,
                  expires_at: ctx.key.expiresAt ? new Date(ctx.key.expiresAt).toISOString() : null,
                }
              : null,
            limits: {
              requests_per_minute: l.requestsPerMinute,
              tokens_per_minute: l.tokensPerMinute,
              tokens_per_day: l.tokensPerDay,
              concurrent_requests: l.concurrentRequests,
              route_calls_per_minute: l.routeCallsPerMinute,
              max_body_bytes: l.maxBodyBytes,
              max_messages: l.maxMessages,
              max_output_tokens: l.maxOutputTokens,
              max_cost_tier: l.maxCostTier,
              policies: l.policies,
            },
          });
        },
      },
    ],
  };

  // ---------------------------------------------------------------- server

  const server = createServer(async (req, res) => {
    const id = requestId(req);
    const started = performance.now();
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const entry: LogEntry = { request_id: id, method: req.method, path };
    res.setHeader("x-request-id", id);
    securityHeaders(res);
    res.on("finish", () => {
      log({
        ...entry,
        status: res.statusCode,
        ms: Math.round((performance.now() - started) * 10) / 10,
      });
    });

    try {
      if (cors(req, res, options.corsOrigins ?? [])) return;

      if (req.method === "GET" && path === "/healthz") return sendJson(res, 200, { ok: true });
      if (req.method === "GET" && path === "/readyz") {
        return store.ping() ? sendJson(res, 200, { ok: true }) : sendJson(res, 503, { ok: false });
      }
      if (req.method === "GET" && path === "/") {
        const nonce = randomBytes(16).toString("base64");
        res.setHeader(
          "content-security-policy",
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        );
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(playgroundHtml(nonce, !devUser));
        return;
      }

      const handlers = endpoints[path];
      if (!handlers)
        throw new ApiError(404, "not_found", "unknown_endpoint", `No endpoint ${path}.`);
      const endpoint = handlers.find((h) => h.method === req.method);
      if (!endpoint) {
        res.setHeader("allow", [...handlers.map((h) => h.method), "OPTIONS"].join(", "));
        throw new ApiError(
          405,
          "invalid_request",
          "method_not_allowed",
          `Use ${handlers.map((h) => h.method).join(" or ")} for ${path}.`,
        );
      }

      const { user, key } = authenticate(req);
      entry.user_id = user.id;
      entry.key_id = key?.id ?? null;
      if (endpoint.scope && key && !key.scopes.includes(endpoint.scope)) {
        throw new ApiError(
          403,
          "permission_error",
          "insufficient_scope",
          `This key lacks the "${endpoint.scope}" scope.`,
        );
      }
      const ctx: Ctx = { id, started, user, key, limits: planLimits(user.plan), log: entry };
      await endpoint.handle(ctx, req, res);
    } catch (error) {
      const e = toApiError(error);
      entry.error = e.code;
      if (!(error instanceof ApiError)) entry.cause = String((error as Error)?.message ?? error);
      sendError(res, e, id);
    }
  });

  server.headersTimeout = 15_000; // time to send request headers
  server.requestTimeout = 60_000; // time to send the whole request (responses may stream longer)
  server.keepAliveTimeout = 65_000; // outlast common load balancer idle timeouts
  server.maxHeadersCount = 100;

  return {
    server,
    async shutdown(graceMs = 10_000) {
      server.close();
      server.closeIdleConnections();
      const deadline = Date.now() + graceMs;
      while (active.size > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      for (const controller of active) controller.abort();
      server.closeAllConnections();
      limiter.close();
    },
  };
}

function textOf(content: string | Array<{ text: string }>): string {
  return typeof content === "string" ? content : content.map((p) => p.text).join("");
}

function toMessage(m: {
  role: "user" | "assistant";
  content: string | Array<{ text: string }>;
}): Message {
  return { role: m.role, content: [{ type: "text", text: textOf(m.content) }] };
}

function routeSummary(ref: ModelRef, routes: RouteEvent[]) {
  if (ref.provider !== AUTO || routes.length === 0) return null;
  const first = routes[0];
  return {
    policy: isPolicy(ref.model) ? ref.model : "balanced",
    chosen: first ? formatModelRef(first.model) : null,
    reasons: first?.reasons ?? [],
    elapsed_ms: first?.elapsedMs !== undefined ? round3(first.elapsedMs) : null,
    fallbacks: routes
      .filter((r) => r.fallbackFrom)
      .map((r) => ({
        from: formatModelRef(r.fallbackFrom as ModelRef),
        to: formatModelRef(r.model),
        reason: r.reasons[0] ?? "",
      })),
  };
}

function coastUsage(usage: Usage | undefined, cost: number | null) {
  return {
    input_tokens: usage?.inputTokens ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
    cache_read_tokens: usage?.cacheReadTokens ?? 0,
    cost_usd: cost,
  };
}

function openAIUsage(usage: Usage | undefined) {
  const input = usage?.inputTokens ?? 0;
  const output = usage?.outputTokens ?? 0;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: input + output,
    prompt_tokens_details: { cached_tokens: usage?.cacheReadTokens ?? 0 },
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Loopback hosts are safe for --dev; anything else needs real keys. */
export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}
