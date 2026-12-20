import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CoastError } from "../core/errors.js";
import type { ChatRequest, StreamEvent } from "../core/types.js";
import { AnthropicProvider, buildParams } from "./anthropic.js";

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let handler: Handler = () => {};
let lastBody: Record<string, unknown> = {};
let lastHeaders: IncomingMessage["headers"] = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      lastHeaders = req.headers;
      lastBody = body ? JSON.parse(body) : {};
      handler(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

function provider(): AnthropicProvider {
  return new AnthropicProvider({
    client: new Anthropic({ apiKey: "test-key", baseURL: baseUrl, maxRetries: 0 }),
  });
}

function sse(res: ServerResponse, events: Array<Record<string, unknown>>): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  res.end();
}

function request(model: string, text = "hi"): ChatRequest {
  return {
    model: { provider: "anthropic", model },
    messages: [{ role: "user", content: [{ type: "text", text }] }],
    params: {},
  };
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const HAPPY_STREAM = [
  {
    type: "message_start",
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 1 },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: "Short question." },
  },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " there." } },
  { type: "content_block_stop", index: 1 },
  {
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 7 },
  },
  { type: "message_stop" },
];

describe("AnthropicProvider.chatStream", () => {
  it("translates a stream into canonical events", async () => {
    handler = (_req, _body, res) => sse(res, HAPPY_STREAM);
    const events = await collect(provider().chatStream(request("claude-opus-5-5")));

    expect(events).toEqual([
      {
        type: "start",
        id: "msg_1",
        model: { provider: "anthropic", model: "claude-opus-5-5" },
      },
      { type: "reasoning", text: "Short question." },
      { type: "text", text: "Hello" },
      { type: "text", text: " there." },
      {
        type: "usage",
        usage: { inputTokens: 12, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      { type: "finish", reason: "stop" },
    ]);
  });

  it("sends the refusal fallback beta for Claude Opus 5.5", async () => {
    handler = (_req, _body, res) => sse(res, HAPPY_STREAM);
    await collect(provider().chatStream(request("claude-opus-5-5")));

    expect(lastBody.fallbacks).toBe("default");
    expect(lastBody.stream).toBe(true);
    expect(String(lastHeaders["anthropic-beta"])).toContain("server-side-fallback-2026-07-01");
  });

  it("does not send fallbacks for models that do not take them", async () => {
    handler = (_req, _body, res) => sse(res, HAPPY_STREAM);
    await collect(provider().chatStream(request("claude-haiku-4-5")));

    expect(lastBody.fallbacks).toBeUndefined();
    expect(lastBody.thinking).toBeUndefined();
  });

  it.each([
    [401, "authentication_error", "auth"],
    [429, "rate_limit_error", "rate_limited"],
    [529, "overloaded_error", "unavailable"],
    [400, "invalid_request_error", "invalid_request"],
  ])("maps HTTP %i to %s → %s", async (status, type, expected) => {
    handler = (_req, _body, res) => {
      res.writeHead(status, { "content-type": "application/json", "retry-after": "3" });
      res.end(JSON.stringify({ type: "error", error: { type, message: `fake ${type}` } }));
    };
    const error = await collect(provider().chatStream(request("claude-opus-5-5"))).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(CoastError);
    expect((error as CoastError).class).toBe(expected);
    if (expected === "rate_limited") expect((error as CoastError).retryAfterMs).toBe(3000);
  });

  it("classifies a too-long prompt as context_too_long", async () => {
    handler = (_req, _body, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", message: "prompt is too long: 2000000 tokens" },
        }),
      );
    };
    const error = await collect(provider().chatStream(request("claude-opus-5-5"))).catch(
      (e: unknown) => e,
    );
    expect((error as CoastError).class).toBe("context_too_long");
  });

  it("maps an error event inside the stream", async () => {
    handler = (_req, _body, res) =>
      sse(res, [
        HAPPY_STREAM[0] as Record<string, unknown>,
        { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
      ]);
    const error = await collect(provider().chatStream(request("claude-opus-5-5"))).catch(
      (e: unknown) => e,
    );
    expect((error as CoastError).class).toBe("unavailable");
  });

  it("reports cancellation as cancelled", async () => {
    handler = () => {}; // never answers
    const controller = new AbortController();
    const pending = collect(
      provider().chatStream(request("claude-opus-5-5"), controller.signal),
    ).catch((e: unknown) => e);
    setTimeout(() => controller.abort(), 20);
    expect(((await pending) as CoastError).class).toBe("cancelled");
  });
});

describe("buildParams", () => {
  it("asks for summarized adaptive thinking on current models", () => {
    expect(buildParams(request("claude-sonnet-5-5")).thinking).toEqual({
      type: "adaptive",
      display: "summarized",
    });
  });

  it("passes system, stop sequences and anthropic extensions through", () => {
    const params = buildParams({
      ...request("claude-opus-5-5"),
      system: "Be brief.",
      params: { stop: ["END"], maxTokens: 100 },
      extensions: { anthropic: { output_config: { effort: "low" } } },
    });
    expect(params.system).toBe("Be brief.");
    expect(params.stop_sequences).toEqual(["END"]);
    expect(params.max_tokens).toBe(100);
    expect(params).toMatchObject({ output_config: { effort: "low" } });
  });
});
