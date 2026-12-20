import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatDraft, ModelClient } from "../client/model-client.js";
import { parseConfig } from "../config/config.js";
import { CoastError } from "../core/errors.js";
import type { ModelRef, StreamEvent } from "../core/types.js";
import { parseModelRef } from "../core/types.js";
import { RoutedClient } from "../router/routed-client.js";
import { Router } from "../router/router.js";
import { createGateway, type Gateway, type LogEntry } from "./server.js";
import { Store } from "./store.js";

/** Stands in for real providers: echoes the last message, or fails on request. */
class EchoClient implements ModelClient {
  systems: Array<string | undefined> = [];
  resolve(selector: string | undefined): ModelRef {
    return parseModelRef(selector ?? "anthropic/claude-haiku-5-5");
  }
  async *stream(ref: ModelRef, draft: ChatDraft): AsyncIterable<StreamEvent> {
    this.systems.push(draft.system);
    if (ref.model === "broken")
      throw new CoastError("rate_limited", "slow down", { retryAfterMs: 2000 });
    yield { type: "start", id: "1", model: ref };
    yield { type: "reasoning", text: "thinking" };
    const last = draft.messages.at(-1)?.content[0]?.text ?? "";
    yield { type: "text", text: "echo: " };
    yield { type: "text", text: last };
    yield { type: "usage", usage: { inputTokens: 1000, outputTokens: 500 } };
    yield { type: "finish", reason: "stop" };
  }
  async models() {
    return [];
  }
}

let store: Store;
let gateway: Gateway;
let url: string;
const echo = new EchoClient();
const logs: LogEntry[] = [];
const keys: Record<string, string> = {};

async function start(dev = false): Promise<{ gateway: Gateway; url: string }> {
  const config = parseConfig('[prompts]\nbase = "You are served by Coast."');
  const router = new Router({ available: new Set(["anthropic", "openai", "google"]) });
  const g = createGateway({
    store,
    client: new RoutedClient(config, { direct: echo, router }),
    productRouter: new Router(),
    availableProviders: new Set(["anthropic", "openai", "google"]),
    corsOrigins: ["https://app.example.com"],
    dev,
    log: (entry) => logs.push(entry),
  });
  await new Promise<void>((resolve) => g.server.listen(0, "127.0.0.1", resolve));
  return { gateway: g, url: `http://127.0.0.1:${(g.server.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  store = await Store.open(":memory:");
  for (const [name, plan] of [
    ["free", "free"],
    ["pro", "pro"],
    ["limited", "free"],
    ["suspended", "pro"],
  ] as const) {
    const user = store.createUser({ email: `${name}@example.com`, plan });
    keys[name] = store.createKey(user.id).secret;
  }
  const pro = store.requireUser("pro@example.com");
  keys.routeOnly = store.createKey(pro.id, { scopes: ["route"] }).secret;
  const revoked = store.createKey(pro.id);
  store.revokeKey(revoked.key.id);
  keys.revoked = revoked.secret;
  store.setStatus(store.requireUser("suspended@example.com").id, "suspended");
  ({ gateway, url } = await start());
});

afterAll(async () => {
  await gateway.shutdown(100);
  store.close();
});

function call(
  path: string,
  body?: unknown,
  key: string | null = keys.pro ?? null,
  headers: Record<string, string> = {},
) {
  return fetch(url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

async function errorOf(res: Response) {
  return (
    (await res.json()) as {
      error: {
        type: string;
        code: string;
        message: string;
        param: string | null;
        request_id: string;
      };
    }
  ).error;
}

const hello = { messages: [{ role: "user", content: "hello there" }] };

describe("authentication and authorization", () => {
  it("rejects missing, invalid, revoked and suspended keys with precise codes", async () => {
    expect((await errorOf(await call("/v1/chat", hello, null))).code).toBe("missing_api_key");
    expect((await errorOf(await call("/v1/chat", hello, "coast_sk_nope"))).code).toBe(
      "invalid_api_key",
    );
    expect((await errorOf(await call("/v1/chat", hello, keys.revoked ?? ""))).code).toBe(
      "revoked_api_key",
    );
    const suspended = await call("/v1/chat", hello, keys.suspended ?? "");
    expect(suspended.status).toBe(403);
    expect((await errorOf(suspended)).code).toBe("account_suspended");
  });

  it("accepts x-api-key as well as Bearer", async () => {
    const res = await call("/v1/me", undefined, null, { "x-api-key": keys.pro ?? "" });
    expect(res.status).toBe(200);
  });

  it("enforces key scopes", async () => {
    const res = await call("/v1/chat", hello, keys.routeOnly ?? "");
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe("insufficient_scope");
    expect((await call("/v1/route", { prompt: "hi" }, keys.routeOnly ?? "")).status).toBe(200);
  });

  it("describes the account and its plan", async () => {
    const body = (await (await call("/v1/me", undefined, keys.free ?? "")).json()) as {
      user: { plan: string };
      limits: { requests_per_minute: number; policies: string[] };
    };
    expect(body.user.plan).toBe("free");
    expect(body.limits.requests_per_minute).toBe(20);
    expect(body.limits.policies).not.toContain("quality");
  });
});

describe("POST /v1/chat", () => {
  it("routes, injects prompts, answers, and reports usage and cost", async () => {
    const res = await call("/v1/chat", {
      ...hello,
      system: "Be brief.",
      metadata: { team: "growth" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toMatch(/^req_/);
    expect(res.headers.get("x-coast-model")).toMatch(/^(anthropic|openai|google)\//);
    expect(res.headers.get("x-ratelimit-limit-requests")).toBe("120");
    const body = (await res.json()) as {
      object: string;
      content: string;
      reasoning: string;
      route: { policy: string; reasons: string[] };
      usage: { input_tokens: number; output_tokens: number };
      metadata: Record<string, string>;
    };
    expect(body.object).toBe("chat.response");
    expect(body.content).toBe("echo: hello there");
    expect(body.reasoning).toBe("thinking");
    expect(body.route.policy).toBe("balanced");
    expect(body.route.reasons.length).toBeGreaterThan(0);
    expect(body.usage).toMatchObject({ input_tokens: 1000, output_tokens: 500 });
    expect(body.metadata).toEqual({ team: "growth" });
    expect(echo.systems.at(-1)).toBe("You are served by Coast.\n\nBe brief.");
  });

  it("streams route, start, reasoning, delta and done events", async () => {
    const res = await call("/v1/chat", { ...hello, stream: true });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    const events = [...text.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(events).toEqual(["route", "start", "reasoning", "delta", "delta", "done"]);
    expect(text).toContain('"usage":{"input_tokens":1000,"output_tokens":500');
  });

  it("calls a named model directly and prices it from the catalog", async () => {
    const res = await call("/v1/chat", { ...hello, model: "anthropic/claude-haiku-5-5" });
    const body = (await res.json()) as { route: unknown; usage: { cost_usd: number } };
    expect(body.route).toBeNull();
    // 1000 × $0.10/M + 500 × $0.50/M
    expect(body.usage.cost_usd).toBeCloseTo(0.00035, 8);
  });

  it("maps provider failures to HTTP statuses before streaming starts", async () => {
    const res = await call("/v1/chat", { ...hello, model: "anthropic/broken", stream: true });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("2");
    expect((await errorOf(res)).code).toBe("rate_limited");
  });
});

describe("request shape control", () => {
  const cases: Array<[string, unknown, string]> = [
    ["unknown fields", { ...hello, temprature: 1 }, 'unknown field "temprature"'],
    [
      "a last message from the assistant",
      {
        messages: [
          { role: "user", content: "a" },
          { role: "assistant", content: "b" },
        ],
      },
      "last message must be from the user",
    ],
    [
      "an empty last message",
      { messages: [{ role: "user", content: "   " }] },
      "last message is empty",
    ],
    [
      "a system role inside messages",
      { messages: [{ role: "system", content: "x" }] },
      "messages.0.role",
    ],
    ["out-of-range temperature", { ...hello, temperature: 3 }, "temperature"],
    ["too many stop sequences", { ...hello, stop: ["a", "b", "c", "d", "e"] }, "stop"],
    ["bad model names", { ...hello, model: "../etc/passwd" }, "model"],
    [
      "too many metadata keys",
      {
        ...hello,
        metadata: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, "v"])),
      },
      "metadata",
    ],
  ];
  for (const [name, body, expected] of cases) {
    it(`rejects ${name}`, async () => {
      const res = await call("/v1/chat", body);
      expect(res.status).toBe(400);
      const error = await errorOf(res);
      expect(error.code).toBe("invalid_request_body");
      expect(`${error.param} ${error.message}`).toContain(expected);
      if (name === "unknown fields") expect(error.param).toBe("temprature");
      expect(error.request_id).toMatch(/^req_/);
    });
  }

  it("applies the plan's size limits", async () => {
    const tooManyTokens = await call("/v1/chat", { ...hello, max_tokens: 10_000 }, keys.free ?? "");
    expect((await errorOf(tooManyTokens)).param).toBe("max_tokens");
    const huge = await call(
      "/v1/chat",
      { messages: [{ role: "user", content: "x".repeat(300_000) }] },
      keys.free ?? "",
    );
    expect(huge.status).toBe(413);
    expect((await errorOf(huge)).code).toBe("body_too_large");
  });

  it("rejects non-JSON, empty and non-object bodies", async () => {
    const text = await fetch(`${url}/v1/chat`, {
      method: "POST",
      headers: { authorization: `Bearer ${keys.pro}`, "content-type": "text/plain" },
      body: "hi",
    });
    expect(text.status).toBe(415);
    expect((await errorOf(await call("/v1/chat", "{oops"))).code).toBe("invalid_json");
    expect((await errorOf(await call("/v1/chat", "[1,2]"))).code).toBe("invalid_body");
  });

  it("keeps plan-restricted models and policies out", async () => {
    const quality = await call("/v1/chat", { ...hello, model: "auto/quality" }, keys.free ?? "");
    expect((await errorOf(quality)).code).toBe("policy_not_on_plan");
    const opus = await call(
      "/v1/chat",
      { ...hello, model: "anthropic/claude-opus-5-5" },
      keys.free ?? "",
    );
    expect((await errorOf(opus)).code).toBe("model_not_on_plan");
    // Routing on the free plan stays within its cost tier, even for hard requests.
    const hard = await call(
      "/v1/chat",
      {
        messages: [
          {
            role: "user",
            content:
              "Design a distributed, production-ready system with failure modes and edge cases in depth",
          },
        ],
      },
      keys.free ?? "",
    );
    const served = hard.headers.get("x-coast-model") ?? "";
    expect([
      "anthropic/claude-opus-5-5",
      "anthropic/claude-fable-5-2",
      "anthropic/claude-sonnet-5-5",
    ]).not.toContain(served);
  });
});

describe("POST /v1/chat/completions (OpenAI-compatible)", () => {
  const body = {
    model: "auto",
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ],
  };

  it("answers in OpenAI's shape", async () => {
    const res = await call("/v1/chat/completions", body);
    const json = (await res.json()) as {
      object: string;
      choices: Array<{ message: { content: string }; finish_reason: string }>;
      usage: { total_tokens: number };
    };
    expect(json.object).toBe("chat.completion");
    expect(json.choices[0]?.message.content).toBe("echo: hi");
    expect(json.choices[0]?.finish_reason).toBe("stop");
    expect(json.usage.total_tokens).toBe(1500);
  });

  it("streams chunks, an optional usage chunk, and [DONE]", async () => {
    const res = await call("/v1/chat/completions", {
      ...body,
      stream: true,
      stream_options: { include_usage: true },
    });
    const lines = (await res.text()).split("\n").filter((l) => l.startsWith("data: "));
    expect(lines.at(-1)).toBe("data: [DONE]");
    const chunks = lines.slice(0, -1).map(
      (l) =>
        JSON.parse(l.slice(6)) as {
          choices: Array<{ delta: { content?: string } }>;
          usage?: unknown;
        },
    );
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? "").join("")).toBe("echo: hi");
    expect(chunks.at(-1)?.usage).toBeDefined();
  });

  it("refuses OpenAI features Coast does not support, by name", async () => {
    const res = await call("/v1/chat/completions", { ...body, tools: [] });
    const error = await errorOf(res);
    expect(error.code).toBe("unsupported_parameter");
    expect(error.param).toBe("tools");
  });
});

describe("POST /v1/route (the router product)", () => {
  it("returns a decision with classification and timing", async () => {
    const res = await call("/v1/route", {
      prompt: "Prove that sqrt(2) is irrational",
      routing: { policy: "quality" },
      explain: true,
    });
    const body = (await res.json()) as {
      object: string;
      model: string;
      classification: { task: string };
      elapsed_ms: number;
      ranked: unknown[];
    };
    expect(body.object).toBe("route.decision");
    expect(body.classification.task).toBe("reasoning");
    expect(body.elapsed_ms).toBeLessThan(20);
    expect(body.ranked.length).toBeGreaterThan(3);
  });

  it("honours the caller's provider list and exclusions", async () => {
    const res = await call("/v1/route", {
      prompt: "hello",
      providers: ["openai"],
      routing: { exclude: ["openai/gpt-5-nano"] },
    });
    const body = (await res.json()) as { model: string; fallbacks: string[] };
    expect(body.model.startsWith("openai/")).toBe(true);
    expect([body.model, ...body.fallbacks]).not.toContain("openai/gpt-5-nano");
  });

  it("explains when nothing fits", async () => {
    const res = await call("/v1/route", { prompt: "hello", providers: ["nobody"] });
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe("no_model_available");
  });
});

describe("rate limits and usage", () => {
  it("returns 429 with retry-after once the plan's request rate is used", async () => {
    let last: Response | undefined;
    for (let i = 0; i < 21; i++) last = await call("/v1/chat", hello, keys.limited ?? "");
    expect(last?.status).toBe(429);
    expect(last?.headers.get("retry-after")).toBeTruthy();
    expect((await errorOf(last as Response)).code).toBe("rate_limit_requests");
  });

  it("tracks usage per user, including failures, without storing text", async () => {
    const res = await call("/v1/usage?days=1&group_by=model");
    const body = (await res.json()) as {
      data: Array<Record<string, unknown>>;
      totals: { requests: number; errors: number };
    };
    expect(body.totals.requests).toBeGreaterThan(3);
    expect(body.totals.errors).toBeGreaterThanOrEqual(1);
    expect(body.data.some((r) => r.model === "anthropic/claude-haiku-5-5")).toBe(true);
    expect((await call("/v1/usage?days=500")).status).toBe(400);
    expect((await call("/v1/usage?bogus=1")).status).toBe(400);
  });

  it("never logs prompt or answer text", () => {
    const all = JSON.stringify(logs);
    expect(all).not.toContain("hello there");
    expect(all).not.toContain("echo:");
    expect(all).toContain("request_id");
  });
});

describe("HTTP behaviour", () => {
  it("echoes a sane x-request-id and replaces an unsafe one", async () => {
    const good = await call("/v1/me", undefined, keys.pro ?? "", {
      "x-request-id": "trace-12345678",
    });
    expect(good.headers.get("x-request-id")).toBe("trace-12345678");
    const bad = await call("/v1/me", undefined, keys.pro ?? "", { "x-request-id": "<script>" });
    expect(bad.headers.get("x-request-id")).toMatch(/^req_/);
  });

  it("answers 404 and 405 with an Allow header", async () => {
    expect((await call("/v2/chat", hello)).status).toBe(404);
    const wrong = await call("/v1/chat");
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("POST, OPTIONS");
  });

  it("allows CORS only for configured origins", async () => {
    const ok = await fetch(`${url}/v1/chat`, {
      method: "OPTIONS",
      headers: { origin: "https://app.example.com" },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    const no = await fetch(`${url}/v1/chat`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    });
    expect(no.status).toBe(403);
  });

  it("sets security headers and serves health checks without auth", async () => {
    const res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fetch(`${url}/readyz`)).status).toBe(200);
    const page = await fetch(`${url}/`);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  });
});

describe("dev mode", () => {
  it("needs no key and records usage under a local user", async () => {
    const dev = await start(true);
    const res = await fetch(`${dev.url}/v1/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hello),
    });
    expect(res.status).toBe(200);
    expect(store.findUser("local@coast.dev")?.plan).toBe("dev");
    await dev.gateway.shutdown(100);
  });
});
