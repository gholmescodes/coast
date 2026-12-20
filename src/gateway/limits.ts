import type { PlanLimits } from "./plans.js";

/**
 * A token bucket: holds up to `capacity`, refills continuously over a minute.
 * May go negative when actual usage exceeds the estimate; later calls then wait.
 */
class Bucket {
  private level: number;
  private updated: number;

  constructor(
    private capacity: number,
    now: number,
  ) {
    this.level = capacity;
    this.updated = now;
  }

  private refill(now: number, capacity: number): void {
    this.capacity = capacity;
    const elapsed = Math.max(0, now - this.updated);
    this.level = Math.min(capacity, this.level + (elapsed / 60_000) * capacity);
    this.updated = now;
  }

  /** Take `amount` if available. */
  take(amount: number, now: number, capacity: number): boolean {
    this.refill(now, capacity);
    if (this.level < amount) return false;
    this.level -= amount;
    return true;
  }

  /** Charge unconditionally (actual usage known after the fact). */
  charge(amount: number, now: number, capacity: number): void {
    this.refill(now, capacity);
    this.level -= amount;
  }

  /** Can `amount` be taken right now? */
  has(amount: number, now: number, capacity: number): boolean {
    this.refill(now, capacity);
    return this.level >= amount;
  }

  remaining(): number {
    return Math.max(0, Math.floor(this.level));
  }

  /** Milliseconds until `amount` would be available. */
  waitFor(amount: number): number {
    const missing = amount - this.level;
    return missing <= 0 ? 0 : Math.ceil((missing / this.capacity) * 60_000);
  }

  /** Milliseconds until full. */
  untilFull(): number {
    return this.waitFor(this.capacity);
  }

  idleSince(): number {
    return this.updated;
  }
}

type UserState = {
  requests: Bucket;
  tokens: Bucket;
  routes: Bucket;
  inFlight: number;
  /** UTC day (YYYY-MM-DD) and tokens used in it. */
  day: string;
  dayTokens: number;
  dayLoaded: boolean;
};

export type LimitKind = "requests" | "tokens" | "concurrency" | "daily_tokens" | "route_calls";

export type LimitResult =
  | { ok: true; headers: Record<string, string>; release: () => void }
  | {
      ok: false;
      kind: LimitKind;
      retryAfterMs: number;
      message: string;
      headers: Record<string, string>;
    };

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function startOfUtcDay(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Per-user rate limits and quotas, in memory. Limits apply per user across all of
 * their keys. One gateway process holds the counters; running several instances
 * needs a shared store (Redis) behind this same interface.
 */
export class RateLimiter {
  private readonly users = new Map<string, UserState>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    /** Tokens a user has used since a time, from the usage store (for daily quotas after a restart). */
    private readonly tokensSince: (userId: string, since: number) => number,
    private readonly now: () => number = Date.now,
  ) {
    // Forget users idle for 10 minutes; their buckets would be full again anyway.
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  close(): void {
    clearInterval(this.sweeper);
  }

  /** Admit a chat request with an estimated input size. Call `release` when it ends. */
  admitChat(userId: string, limits: PlanLimits, estimatedTokens: number): LimitResult {
    const now = this.now();
    const s = this.state(userId, limits, now);

    if (s.inFlight >= limits.concurrentRequests) {
      return this.deny(
        s,
        limits,
        "concurrency",
        1_000,
        `Too many requests in flight (limit ${limits.concurrentRequests}).`,
      );
    }
    if (limits.tokensPerDay !== null && s.dayTokens >= limits.tokensPerDay) {
      const reset = startOfUtcDay(now) + 86_400_000 - now;
      return this.deny(
        s,
        limits,
        "daily_tokens",
        reset,
        `Daily token quota used (${limits.tokensPerDay} tokens). Resets at 00:00 UTC.`,
      );
    }
    // A single request larger than the per-minute budget could never pass: say so.
    if (estimatedTokens > limits.tokensPerMinute) {
      return this.deny(
        s,
        limits,
        "tokens",
        0,
        `This request (~${estimatedTokens} tokens) is larger than your plan's ${limits.tokensPerMinute} tokens/minute.`,
      );
    }
    if (!s.tokens.has(estimatedTokens, now, limits.tokensPerMinute)) {
      return this.deny(
        s,
        limits,
        "tokens",
        s.tokens.waitFor(estimatedTokens),
        "Token rate limit reached.",
      );
    }
    if (!s.requests.take(1, now, limits.requestsPerMinute)) {
      return this.deny(s, limits, "requests", s.requests.waitFor(1), "Request rate limit reached.");
    }

    s.inFlight++;
    let released = false;
    return {
      ok: true,
      headers: this.headers(s, limits),
      release: () => {
        if (!released) {
          released = true;
          s.inFlight--;
        }
      },
    };
  }

  /** Charge actual tokens once a request finishes. */
  charge(userId: string, limits: PlanLimits, tokens: number): void {
    const now = this.now();
    const s = this.state(userId, limits, now);
    s.tokens.charge(tokens, now, limits.tokensPerMinute);
    s.dayTokens += tokens;
  }

  /** Admit a router-only decision. */
  admitRoute(userId: string, limits: PlanLimits): LimitResult {
    const now = this.now();
    const s = this.state(userId, limits, now);
    if (!s.routes.take(1, now, limits.routeCallsPerMinute)) {
      return this.deny(
        s,
        limits,
        "route_calls",
        s.routes.waitFor(1),
        "Route call rate limit reached.",
      );
    }
    return {
      ok: true,
      headers: {
        "x-ratelimit-limit-route-calls": String(limits.routeCallsPerMinute),
        "x-ratelimit-remaining-route-calls": String(s.routes.remaining()),
      },
      release: () => {},
    };
  }

  private state(userId: string, limits: PlanLimits, now: number): UserState {
    let s = this.users.get(userId);
    if (!s) {
      s = {
        requests: new Bucket(limits.requestsPerMinute, now),
        tokens: new Bucket(limits.tokensPerMinute, now),
        routes: new Bucket(limits.routeCallsPerMinute, now),
        inFlight: 0,
        day: utcDay(now),
        dayTokens: 0,
        dayLoaded: false,
      };
      this.users.set(userId, s);
    }
    const today = utcDay(now);
    if (s.day !== today) {
      s.day = today;
      s.dayTokens = 0;
      s.dayLoaded = false;
    }
    if (!s.dayLoaded) {
      s.dayTokens = Math.max(s.dayTokens, this.tokensSince(userId, startOfUtcDay(now)));
      s.dayLoaded = true;
    }
    return s;
  }

  private headers(s: UserState, limits: PlanLimits): Record<string, string> {
    const headers: Record<string, string> = {
      "x-ratelimit-limit-requests": String(limits.requestsPerMinute),
      "x-ratelimit-remaining-requests": String(s.requests.remaining()),
      "x-ratelimit-reset-requests": `${Math.ceil(s.requests.untilFull() / 1000)}s`,
      "x-ratelimit-limit-tokens": String(limits.tokensPerMinute),
      "x-ratelimit-remaining-tokens": String(s.tokens.remaining()),
      "x-ratelimit-reset-tokens": `${Math.ceil(s.tokens.untilFull() / 1000)}s`,
    };
    if (limits.tokensPerDay !== null) {
      headers["x-quota-limit-tokens-day"] = String(limits.tokensPerDay);
      headers["x-quota-remaining-tokens-day"] = String(
        Math.max(0, limits.tokensPerDay - s.dayTokens),
      );
    }
    return headers;
  }

  private deny(
    s: UserState,
    limits: PlanLimits,
    kind: LimitKind,
    retryAfterMs: number,
    message: string,
  ): LimitResult {
    const headers = this.headers(s, limits);
    if (retryAfterMs > 0)
      headers["retry-after"] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
    return { ok: false, kind, retryAfterMs, message, headers };
  }

  private sweep(): void {
    const cutoff = this.now() - 600_000;
    for (const [id, s] of this.users) {
      if (s.inFlight === 0 && s.requests.idleSince() < cutoff && s.tokens.idleSince() < cutoff) {
        this.users.delete(id);
      }
    }
  }
}
