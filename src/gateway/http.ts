import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CoastError, type ErrorClass } from "../core/errors.js";

/** Every error the API returns has this shape. */
export type ApiErrorBody = {
  error: { type: string; code: string; message: string; param: string | null; request_id: string };
};

/** An error with an HTTP status, a stable machine code, and safe text for the caller. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    readonly code: string,
    message: string,
    readonly param: string | null = null,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const STATUS: Record<ErrorClass, number> = {
  invalid_request: 400,
  context_too_long: 413,
  content_filtered: 422,
  unsupported: 422,
  rate_limited: 429, // upstream provider limit
  cancelled: 499,
  auth: 502, // the gateway's own provider credentials failed: not the caller's fault
  connection: 502,
  unavailable: 503,
  timeout: 504,
  config: 500,
};

/** Map anything thrown to an ApiError. Unknown errors never leak internals. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof CoastError) {
    const status = STATUS[error.class] ?? 500;
    const type =
      status >= 500
        ? "upstream_error"
        : status === 429
          ? "upstream_rate_limited"
          : "invalid_request";
    // Provider auth/config failures are ours to fix; don't show their details to callers.
    const message =
      error.class === "auth" || error.class === "config"
        ? "The gateway could not reach a model provider. The operator has been notified in the logs."
        : error.message;
    const headers: Record<string, string> = {};
    if (error.retryAfterMs) headers["retry-after"] = String(Math.ceil(error.retryAfterMs / 1000));
    return new ApiError(status, type, error.class, message, null, headers);
  }
  return new ApiError(500, "server_error", "internal", "Internal gateway error.");
}

const INCOMING_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Use the caller's x-request-id if it is sane, otherwise make one. */
export function requestId(req: IncomingMessage): string {
  const incoming = req.headers["x-request-id"];
  if (typeof incoming === "string" && INCOMING_ID.test(incoming)) return incoming;
  return `req_${randomBytes(12).toString("base64url")}`;
}

export function securityHeaders(res: ServerResponse): void {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("cache-control", "no-store");
  res.setHeader("cross-origin-resource-policy", "same-origin");
}

/** CORS for an explicit allowlist only. Returns true if this was a preflight (already answered). */
export function cors(
  req: IncomingMessage,
  res: ServerResponse,
  allowed: readonly string[],
): boolean {
  const origin = req.headers.origin;
  const ok = typeof origin === "string" && (allowed.includes(origin) || allowed.includes("*"));
  if (ok) {
    res.setHeader("access-control-allow-origin", allowed.includes("*") ? "*" : origin);
    res.setHeader("vary", "origin");
    res.setHeader(
      "access-control-expose-headers",
      "x-request-id, x-coast-model, x-coast-route, retry-after, x-ratelimit-limit-requests, x-ratelimit-remaining-requests, x-ratelimit-reset-requests, x-ratelimit-limit-tokens, x-ratelimit-remaining-tokens, x-ratelimit-reset-tokens",
    );
  }
  if (req.method === "OPTIONS") {
    if (ok) {
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      res.setHeader(
        "access-control-allow-headers",
        "authorization, x-api-key, content-type, x-request-id",
      );
      res.setHeader("access-control-max-age", "600");
    }
    res.writeHead(ok ? 204 : 403).end();
    return true;
  }
  return false;
}

/** Read a JSON body with a hard size limit, without buffering more than the limit. */
export async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const type = String(req.headers["content-type"] ?? "");
  if (!/^application\/json\b/i.test(type)) {
    throw new ApiError(
      415,
      "invalid_request",
      "unsupported_media_type",
      "Send Content-Type: application/json.",
    );
  }
  const encoding = req.headers["content-encoding"];
  if (encoding && encoding !== "identity") {
    throw new ApiError(
      415,
      "invalid_request",
      "unsupported_encoding",
      "Compressed request bodies are not accepted.",
    );
  }
  const tooLarge = () =>
    new ApiError(
      413,
      "invalid_request",
      "body_too_large",
      `Request body is larger than your plan's ${maxBytes} bytes.`,
    );
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume(); // drain so the connection can be reused
    throw tooLarge();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      req.destroy();
      throw tooLarge();
    }
    chunks.push(chunk as Buffer);
  }
  if (size === 0)
    throw new ApiError(400, "invalid_request", "empty_body", "Request body is empty.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "invalid_request", "invalid_json", "Request body is not valid JSON.");
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

export function sendError(res: ServerResponse, error: ApiError, id: string): void {
  const body: ApiErrorBody = {
    error: {
      type: error.type,
      code: error.code,
      message: error.message,
      param: error.param,
      request_id: id,
    },
  };
  sendJson(res, error.status, body, error.headers);
}

/**
 * Server-sent events with backpressure (waits for the socket to drain instead of
 * buffering without bound) and a heartbeat comment so proxies keep the stream open.
 */
export class SseWriter {
  private readonly heartbeat: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly res: ServerResponse,
    headers: Record<string, string>,
    heartbeatMs = 15_000,
  ) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no", // tell nginx not to buffer
      ...headers,
    });
    res.flushHeaders();
    this.heartbeat = setInterval(() => {
      if (!this.closed) res.write(": ping\n\n");
    }, heartbeatMs);
    this.heartbeat.unref();
    res.on("close", () => this.close());
  }

  /** `event` omitted means a plain `data:` line (the OpenAI wire format). */
  async send(data: unknown, event?: string): Promise<void> {
    if (this.closed) return;
    const text = typeof data === "string" ? data : JSON.stringify(data);
    const frame = `${event ? `event: ${event}\n` : ""}data: ${text}\n\n`;
    if (!this.res.write(frame)) {
      await Promise.race([once(this.res, "drain"), once(this.res, "close")]);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    if (!this.res.writableEnded) this.res.end();
  }
}

/** Bearer token from Authorization, or x-api-key. */
export function presentedKey(req: IncomingMessage): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    if (match?.[1]) return match[1];
  }
  const header = req.headers["x-api-key"];
  return typeof header === "string" && header.length > 0 ? header : undefined;
}
