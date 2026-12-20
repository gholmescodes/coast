/**
 * Every Coast error carries a class, because retry and fallback depend on it.
 */
export type ErrorClass =
  // retryable
  | "rate_limited"
  | "unavailable"
  | "timeout"
  | "connection"
  // fallback-eligible (used by the router later)
  | "auth"
  | "unsupported"
  | "context_too_long"
  // terminal
  | "invalid_request"
  | "content_filtered"
  | "cancelled"
  | "config";

const RETRYABLE: ReadonlySet<ErrorClass> = new Set([
  "rate_limited",
  "unavailable",
  "timeout",
  "connection",
]);

export class CoastError extends Error {
  readonly class: ErrorClass;
  readonly provider: string | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    errorClass: ErrorClass,
    message: string,
    options: { provider?: string; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CoastError";
    this.class = errorClass;
    this.provider = options.provider;
    this.retryAfterMs = options.retryAfterMs;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.class);
  }
}
