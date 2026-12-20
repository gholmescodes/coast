import { CoastError, type ErrorClass } from "../core/errors.js";

const CONTEXT_TOO_LONG =
  /context[_ ]length|context window|too many tokens|prompt is too long|maximum context|exceeds the (maximum|limit)/i;

/**
 * Classify an HTTP failure by status code. Shared by every adapter whose SDK
 * exposes a status, so the same failure gets the same class whoever served it.
 */
export function errorFromStatus(
  status: number,
  message: string,
  provider: string,
  label: string,
  options: { retryAfterSeconds?: number; cause?: unknown; authHint?: string } = {},
): CoastError {
  const base = { provider, cause: options.cause };
  let errorClass: ErrorClass;
  let text = message;
  if (status === 401) {
    errorClass = "auth";
    text = `${label} rejected the credentials.${options.authHint ? ` ${options.authHint}` : ""}`;
  } else if (status === 403) {
    errorClass = "auth";
    text = `${label} denied access: ${message}`;
  } else if (status === 429) {
    errorClass = "rate_limited";
    text = `${label} rate limit: ${message}`;
  } else if (status === 404) {
    errorClass = "invalid_request";
    text = `Not found at ${label}: ${message}`;
  } else if (status === 400 || status === 413 || status === 422) {
    errorClass = CONTEXT_TOO_LONG.test(message) ? "context_too_long" : "invalid_request";
  } else if (status === 408 || status === 504) {
    errorClass = "timeout";
    text = `${label} timed out: ${message}`;
  } else if (status >= 500) {
    errorClass = "unavailable";
    text = `${label} is unavailable: ${message}`;
  } else {
    errorClass = "invalid_request";
  }
  const retry = options.retryAfterSeconds;
  return new CoastError(errorClass, text, {
    ...base,
    ...(errorClass === "rate_limited" && retry && Number.isFinite(retry) && retry > 0
      ? { retryAfterMs: retry * 1000 }
      : {}),
  });
}

/** True for the abort errors fetch, DOM and SDKs raise when a signal fires. */
export function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "AbortError" || error.name === "APIUserAbortError")
  );
}

/** Join a message's text parts. */
export function joinText(parts: { text: string }[]): string {
  return parts.map((part) => part.text).join("");
}
