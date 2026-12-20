import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RateLimiter } from "./limits.js";
import { PLANS } from "./plans.js";
import { Store } from "./store.js";

let store: Store;
beforeEach(async () => {
  store = await Store.open(":memory:");
});
afterEach(() => store.close());

describe("users", () => {
  it("creates users with normalized, unique emails", () => {
    const user = store.createUser({ email: "  Ada@Example.com ", plan: "pro" });
    expect(user.email).toBe("ada@example.com");
    expect(store.findUser("ADA@example.com")?.id).toBe(user.id);
    expect(() => store.createUser({ email: "ada@example.com" })).toThrow(/already exists/);
    expect(() => store.createUser({ email: "not-an-email" })).toThrow(/valid email/);
  });
});

describe("API keys", () => {
  it("issues keys whose secret is shown once and stored only as a hash", () => {
    const user = store.createUser({ email: "a@b.co" });
    const { key, secret } = store.createKey(user.id, { name: "ci" });
    expect(secret).toMatch(/^coast_sk_[a-z0-9]{12}_[A-Za-z0-9]{40}$/);
    expect(key.display).toBe(`coast_sk_${key.id}_…${secret.slice(-4)}`);
    expect(JSON.stringify(store.listKeys())).not.toContain(secret.slice(22));
    expect(key.scopes).toEqual(["chat", "route", "models", "usage"]);
  });

  it("verifies good keys and explains bad ones", () => {
    const user = store.createUser({ email: "a@b.co" });
    const { key, secret } = store.createKey(user.id);
    expect(store.verifyKey(secret)).toMatchObject({ ok: true, user: { id: user.id } });
    expect(store.verifyKey(`${secret.slice(0, -1)}X`)).toEqual({ ok: false, reason: "invalid" });
    expect(store.verifyKey(`coast_sk_aaaaaaaaaaaa_${"A".repeat(40)}`)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(store.verifyKey("garbage")).toEqual({ ok: false, reason: "invalid" });

    const expiring = store.createKey(user.id, { expiresAt: 1_000 }, 0);
    expect(store.verifyKey(expiring.secret, 999).ok).toBe(true);
    expect(store.verifyKey(expiring.secret, 1_000)).toEqual({ ok: false, reason: "expired" });

    store.revokeKey(key.id);
    expect(store.verifyKey(secret)).toEqual({ ok: false, reason: "revoked" });

    const other = store.createKey(user.id);
    store.setStatus(user.id, "suspended");
    expect(store.verifyKey(other.secret)).toEqual({ ok: false, reason: "suspended" });
  });

  it("rejects unknown scopes", () => {
    const user = store.createUser({ email: "a@b.co" });
    expect(() => store.createKey(user.id, { scopes: ["admin" as never] })).toThrow(/Unknown scope/);
  });
});

describe("usage", () => {
  it("records usage and summarizes it by day and model", () => {
    const user = store.createUser({ email: "a@b.co" });
    const base = {
      userId: user.id,
      keyId: null,
      endpoint: "chat",
      requestedModel: "auto/balanced",
      policy: "balanced",
      cacheReadTokens: 0,
      latencyMs: 10,
      ttftMs: 5,
      errorClass: null,
      endUser: null,
    };
    const day = Date.UTC(2026, 11, 20, 12);
    store.recordUsage({
      ...base,
      requestId: "r1",
      servedModel: "anthropic/claude-haiku-5-5",
      inputTokens: 100,
      outputTokens: 50,
      costUsd: 0.001,
      status: 200,
      createdAt: day,
    });
    store.recordUsage({
      ...base,
      requestId: "r2",
      servedModel: "openai/gpt-5",
      inputTokens: 10,
      outputTokens: 0,
      costUsd: null,
      status: 429,
      createdAt: day + 1000,
    });
    expect(store.tokensSince(user.id, day - 1)).toBe(160);
    expect(store.usageSummary({ userId: user.id, since: 0, groupBy: "day" })).toEqual([
      {
        bucket: "2026-12-20",
        requests: 2,
        inputTokens: 110,
        outputTokens: 50,
        costUsd: 0.001,
        errors: 1,
      },
    ]);
    expect(store.usageSummary({ since: 0, groupBy: "model" }).map((r) => r.bucket)).toEqual([
      "anthropic/claude-haiku-5-5",
      "openai/gpt-5",
    ]);
  });
});

describe("RateLimiter", () => {
  let clock = 0;
  const tick = (ms: number) => {
    clock += ms;
  };
  let used = 0;
  const limiter = () =>
    new RateLimiter(
      () => used,
      () => clock,
    );

  beforeEach(() => {
    clock = Date.UTC(2026, 11, 20, 12);
    used = 0;
  });

  it("limits requests per minute and refills over time", () => {
    const l = limiter();
    for (let i = 0; i < PLANS.free.requestsPerMinute; i++) {
      const r = l.admitChat("u", PLANS.free, 10);
      expect(r.ok).toBe(true);
      if (r.ok) r.release();
    }
    const denied = l.admitChat("u", PLANS.free, 10);
    expect(denied).toMatchObject({ ok: false, kind: "requests" });
    if (!denied.ok) expect(Number(denied.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    tick(3_000); // 20/min refills one request every 3s
    expect(l.admitChat("u", PLANS.free, 10).ok).toBe(true);
    l.close();
  });

  it("limits concurrent requests until released", () => {
    const l = limiter();
    const a = l.admitChat("u", PLANS.free, 1);
    const b = l.admitChat("u", PLANS.free, 1);
    expect(l.admitChat("u", PLANS.free, 1)).toMatchObject({ ok: false, kind: "concurrency" });
    if (a.ok) a.release();
    expect(l.admitChat("u", PLANS.free, 1).ok).toBe(true);
    if (b.ok) b.release();
    l.close();
  });

  it("charges actual tokens against the per-minute budget", () => {
    const l = limiter();
    expect(l.admitChat("u", PLANS.free, PLANS.free.tokensPerMinute + 1)).toMatchObject({
      ok: false,
      kind: "tokens",
    });
    const r = l.admitChat("u", PLANS.free, 100);
    if (r.ok) r.release();
    l.charge("u", PLANS.free, PLANS.free.tokensPerMinute);
    expect(l.admitChat("u", PLANS.free, 100)).toMatchObject({ ok: false, kind: "tokens" });
    tick(60_000);
    expect(l.admitChat("u", PLANS.free, 100).ok).toBe(true);
    l.close();
  });

  it("enforces the daily quota, including usage from before a restart", () => {
    used = PLANS.free.tokensPerDay;
    const l = limiter();
    const denied = l.admitChat("u", PLANS.free, 10);
    expect(denied).toMatchObject({ ok: false, kind: "daily_tokens" });
    expect(l.admitChat("v", PLANS.enterprise, 10).ok).toBe(true); // unlimited daily
    l.close();
  });

  it("limits each user separately", () => {
    const l = limiter();
    for (let i = 0; i < PLANS.free.routeCallsPerMinute; i++) l.admitRoute("u", PLANS.free);
    expect(l.admitRoute("u", PLANS.free).ok).toBe(false);
    expect(l.admitRoute("other", PLANS.free).ok).toBe(true);
    l.close();
  });
});
