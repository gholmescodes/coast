import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatDraft, ModelClient } from "../client/model-client.js";
import { parseConfig } from "../config/config.js";
import { CoastError } from "../core/errors.js";
import type { ModelRef, StreamEvent } from "../core/types.js";
import { parseModelRef } from "../core/types.js";
import { RoutedClient } from "../router/routed-client.js";
import { Router } from "../router/router.js";
import { createGateway } from "./server.js";

const KEY = "test-gateway-key-0123456789abcdef";

class EchoClient implements ModelClient {
  resolve(selector: string | undefined): ModelRef {
    return parseModelRef(selector ?? "anthropic/claude-opus-5-5");
  }
  async *stream(ref: ModelRef, draft: ChatDraft): AsyncIterable<StreamEvent> {
    if (ref.model === "broken") throw new CoastError("rate_limited", "slow down");
    yield { type: "start", id: "1", model: ref };
    const last = draft.messages.at(-1)?.content[0]?.text ?? "";
    yield { type: "text", text: `echo: ${last}` };
    yield { type: "usage", usage: { inputTokens: 3, outputTokens: 2 } };
    yield { type: "finish", reason: "stop" };
  }
  async models() {
    return [];
  }
}

let server: Server;
let url: string;
const logs: string[] = [];

beforeAll(async () => {
  const router = new Router({ available: new Set(["anthropic"]) });
  const client = new RoutedClient(parseConfig(""), { direct: new EchoClient(), router });
  server = createGateway({ client, apiKey: KEY, whatIf: new Router(), log: (l) => logs.push(l) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

function post(path: string, body: unknown, key: string | null = KEY) {
  return fetch(url + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("gateway security", () => {
  it("requires the gateway key on /v1 routes", async () => {
    expect((await post("/v1/route", { prompt: "hi" }, null)).status).toBe(401);
    expect((await post("/v1/route", { prompt: "hi" }, "wrong")).status).toBe(401);
    expect((await post("/v1/route", { prompt: "hi" })).status).toBe(200);
  });

  it("serves the playground and health check without a key, with a strict CSP", async () => {
    const page = await fetch(`${url}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });

  it("rejects oversized, malformed and unexpected bodies", async () => {
    expect((await post("/v1/route", { prompt: "x".repeat(1_100_000) })).status).toBe(400);
    expect((await post("/v1/route", "{not json")).status).toBe(400);
    expect((await post("/v1/route", { prompt: "hi", extra: true })).status).toBe(400);
    expect((await post("/v1/chat", { messages: [{ role: "system", content: "x" }] })).status).toBe(
      400,
    );
    const res = await fetch(`${url}/v1/route`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "text/plain" },
      body: "hi",
    });
    expect(res.status).toBe(415);
  });

  it("never logs prompt or answer text", async () => {
    await post("/v1/chat", { messages: [{ role: "user", content: "my secret plan" }] });
    expect(logs.join("\n")).not.toContain("secret");
  });
});

describe("gateway API", () => {
  it("routes a request and explains it", async () => {
    const res = await post("/v1/route", {
      prompt: "Prove that 2+2=4 step by step",
      policy: "quality",
    });
    const body = (await res.json()) as {
      model: string;
      classification: { task: string };
      elapsed_ms: number;
    };
    expect(body.model.startsWith("anthropic/")).toBe(true);
    expect(body.classification.task).toBe("reasoning");
    expect(body.elapsed_ms).toBeLessThan(20);
  });

  it("what-if mode ignores missing credentials", async () => {
    const res = await post("/v1/route?what_if=1", { prompt: "hello" });
    const body = (await res.json()) as { skipped: Array<{ reason: string }> };
    expect(body.skipped.some((s) => s.reason.startsWith("no credentials"))).toBe(false);
  });

  it("chats with routing, returning the route and the answer", async () => {
    const res = await post("/v1/chat", { messages: [{ role: "user", content: "hello" }] });
    const body = (await res.json()) as { model: string; text: string; route: unknown[] };
    expect(res.status).toBe(200);
    expect(body.text).toBe("echo: hello");
    expect(body.route).toHaveLength(1);
  });

  it("streams server-sent events", async () => {
    const res = await post("/v1/chat", {
      model: "anthropic/claude-haiku-5-5",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const text = await res.text();
    expect(text).toContain("event: start");
    expect(text).toContain('"text":"echo: hi"');
    expect(text).toContain("event: finish");
  });

  it("maps provider failures to HTTP statuses", async () => {
    const res = await post("/v1/chat", {
      model: "anthropic/broken",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { type: string } }).error.type).toBe("rate_limited");
  });

  it("lists the catalog", async () => {
    const res = await fetch(`${url}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } });
    const body = (await res.json()) as { models: Array<{ id: string }> };
    expect(body.models.some((m) => m.id === "anthropic/claude-opus-5-5")).toBe(true);
  });
});
