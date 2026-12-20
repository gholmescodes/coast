import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import { CoastError, type ErrorClass } from "../core/errors.js";
import type { ChatRequest, Message, StreamEvent } from "../core/types.js";
import { formatModelRef } from "../core/types.js";
import type { RoutedClient } from "../router/routed-client.js";
import { POLICIES, type RouteDecision } from "../router/router.js";
import { playgroundHtml } from "./playground.js";

/** Largest request body accepted. */
const MAX_BODY_BYTES = 1024 * 1024;

const MessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(MAX_BODY_BYTES),
  })
  .strict();

const RouteBody = z
  .object({
    messages: z.array(MessageSchema).min(1).max(500).optional(),
    prompt: z.string().max(MAX_BODY_BYTES).optional(),
    system: z.string().max(100_000).optional(),
    policy: z.enum(POLICIES).optional(),
  })
  .strict()
  .refine((body) => body.messages || body.prompt, { message: "send messages or prompt" });

const ChatBody = z
  .object({
    /** provider/model, an alias, or auto[/policy]. Defaults to auto. */
    model: z.string().max(200).optional(),
    messages: z.array(MessageSchema).min(1).max(500),
    system: z.string().max(100_000).optional(),
    stream: z.boolean().optional(),
    max_tokens: z.number().int().positive().max(1_000_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .strict();

export type GatewayOptions = {
  client: RoutedClient;
  /** When set, every /v1 request needs `Authorization: Bearer <key>`. */
  apiKey?: string;
  /** A router that ignores credentials, for the playground's what-if mode. */
  whatIf?: RoutedClient["router"];
  log?: (line: string) => void;
};

const STATUS: Record<ErrorClass, number> = {
  invalid_request: 400,
  context_too_long: 413,
  rate_limited: 429,
  content_filtered: 422,
  cancelled: 499,
  auth: 502, // the gateway's own provider credentials failed: not the caller's fault
  unsupported: 422,
  connection: 502,
  unavailable: 503,
  timeout: 504,
  config: 500,
};

/**
 * Coast Gateway: one HTTP endpoint in front of every provider. Requests are
 * authenticated, validated, routed, given the operator's system prompts, and sent
 * to the model with fallback. Prompt and answer text is never logged.
 */
export function createGateway(options: GatewayOptions): Server {
  const log = options.log ?? (() => {});
  const keyHash = options.apiKey ? sha256(options.apiKey) : undefined;

  return createServer(async (req, res) => {
    const started = performance.now();
    let routed = "";
    res.on("finish", () => {
      const ms = (performance.now() - started).toFixed(1);
      log(
        `${req.method} ${req.url?.split("?")[0]} ${res.statusCode} ${ms}ms${routed ? ` → ${routed}` : ""}`,
      );
    });
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cache-control", "no-store");

    try {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (req.method === "GET" && path === "/healthz") return send(res, 200, { ok: true });
      if (req.method === "GET" && path === "/") {
        const nonce = randomBytes(16).toString("base64");
        res.setHeader(
          "content-security-policy",
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        );
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(playgroundHtml(nonce, Boolean(keyHash)));
        return;
      }
      if (!path.startsWith("/v1/")) return send(res, 404, error("invalid_request", "Not found."));

      if (keyHash && !authorized(req, keyHash)) {
        res.setHeader("www-authenticate", "Bearer");
        return send(res, 401, error("auth", "Missing or wrong gateway key."));
      }

      if (req.method === "GET" && path === "/v1/models") {
        return send(res, 200, {
          models: options.client.router.models.map((m) => ({
            id: formatModelRef(m.ref),
            label: m.label,
            context_window: m.contextWindow,
            strengths: m.strengths,
            cost_tier: m.costTier,
            speed_tier: m.speedTier,
            reasoning: m.reasoning,
            local: Boolean(m.local),
            ...(m.pricing ? { pricing_per_mtok: m.pricing } : {}),
          })),
        });
      }

      if (req.method !== "POST") return send(res, 405, error("invalid_request", "Use POST."));
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return send(res, 415, error("invalid_request", "Send application/json."));
      }
      const raw = await readBody(req);

      if (path === "/v1/route") {
        const body = parse(RouteBody, raw);
        const whatIf = new URL(req.url ?? "/", "http://x").searchParams.get("what_if") === "1";
        const router = whatIf && options.whatIf ? options.whatIf : options.client.router;
        const decision = router.route({
          messages: body.messages
            ? toMessages(body.messages)
            : toMessages([{ role: "user", content: body.prompt ?? "" }]),
          ...(body.system ? { system: body.system } : {}),
          ...(body.policy ? { policy: body.policy } : {}),
        });
        routed = formatModelRef(decision.model);
        return send(res, 200, decisionJson(decision));
      }

      if (path === "/v1/chat") {
        const body = parse(ChatBody, raw);
        const ref = options.client.resolve(body.model ?? "auto");
        const draft: Omit<ChatRequest, "model"> = {
          messages: toMessages(body.messages),
          ...(body.system ? { system: body.system } : {}),
          params: {
            ...(body.max_tokens ? { maxTokens: body.max_tokens } : {}),
            ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
          },
        };
        // Stop paying for tokens nobody will read.
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) controller.abort();
        });
        const events = options.client.stream(ref, draft, controller.signal);

        if (body.stream) {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            connection: "keep-alive",
          });
          try {
            for await (const event of events) {
              if (event.type === "start") routed = formatModelRef(event.model);
              res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
            }
          } catch (failure) {
            const e = asCoastError(failure);
            res.write(`event: error\ndata: ${JSON.stringify(error(e.class, e.message))}\n\n`);
          }
          res.end();
          return;
        }

        const result = await collect(events);
        routed = result.model ?? "";
        return send(res, 200, result);
      }

      return send(res, 404, error("invalid_request", "Not found."));
    } catch (failure) {
      const e = asCoastError(failure);
      if (res.headersSent) {
        res.end();
        return;
      }
      return send(res, STATUS[e.class] ?? 500, error(e.class, e.message));
    }
  });
}

function decisionJson(d: RouteDecision) {
  return {
    model: formatModelRef(d.model),
    fallbacks: d.fallbacks.map(formatModelRef),
    policy: d.policy,
    elapsed_ms: Math.round(d.elapsedMs * 1000) / 1000,
    reasons: d.reasons,
    classification: d.classification,
    ranked: d.ranked.map((c) => ({
      model: formatModelRef(c.profile.ref),
      label: c.profile.label,
      score: c.score,
      breakdown: c.breakdown,
    })),
    skipped: d.skipped.map((s) => ({ model: formatModelRef(s.ref), reason: s.reason })),
  };
}

async function collect(events: AsyncIterable<StreamEvent>) {
  let text = "";
  let reasoning = "";
  let model: string | undefined;
  let usage: unknown;
  let finish: string | undefined;
  const route: unknown[] = [];
  for await (const event of events) {
    switch (event.type) {
      case "route":
        route.push(event);
        break;
      case "start":
        model = formatModelRef(event.model);
        break;
      case "text":
        text += event.text;
        break;
      case "reasoning":
        reasoning += event.text;
        break;
      case "usage":
        usage = event.usage;
        break;
      case "finish":
        finish = event.reason;
        break;
    }
  }
  return { model, text, ...(reasoning ? { reasoning } : {}), usage, finish, route };
}

function toMessages(messages: Array<{ role: "user" | "assistant"; content: string }>): Message[] {
  return messages.map((m) => ({ role: m.role, content: [{ type: "text", text: m.content }] }));
}

function parse<T>(schema: z.ZodType<T>, raw: string): T {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new CoastError("invalid_request", "Body is not valid JSON.");
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
    throw new CoastError("invalid_request", `Invalid request: ${issues.join("; ")}`);
  }
  return result.data;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      reject(new CoastError("invalid_request", "Request body is too large (1 MiB max)."));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new CoastError("invalid_request", "Request body is too large (1 MiB max)."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Constant-time key check (hashing first makes the lengths equal). */
function authorized(req: IncomingMessage, keyHash: Buffer): boolean {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match?.[1]) return false;
  return timingSafeEqual(sha256(match[1].trim()), keyHash);
}

function error(errorClass: ErrorClass, message: string) {
  return { error: { type: errorClass, message } };
}

function asCoastError(failure: unknown): CoastError {
  if (failure instanceof CoastError) return failure;
  // Never echo unexpected internals to callers.
  return new CoastError("unavailable", "Internal gateway error.", { cause: failure });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Loopback hosts are safe to serve without a key; anything else needs one. */
export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}
