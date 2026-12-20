import OpenAI from "openai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CoastError } from "../core/errors.js";
import type { ChatRequest } from "../core/types.js";
import { collect, FakeServer, json, sse } from "../testing/fake-server.js";
import { ChatCompletionsProvider, OpenAIResponsesProvider } from "./openai.js";

const fake = new FakeServer();
beforeAll(() => fake.start());
afterAll(() => fake.stop());

function client(): OpenAI {
  return new OpenAI({ apiKey: "test-key", baseURL: fake.url, maxRetries: 0 });
}

function responses(): OpenAIResponsesProvider {
  return new OpenAIResponsesProvider({ id: "openai", label: "OpenAI", client: client() });
}

function compatible(): ChatCompletionsProvider {
  return new ChatCompletionsProvider({
    id: "groq",
    label: "Groq",
    client: client(),
    authHint: "Check $GROQ_API_KEY.",
  });
}

function request(provider: string, model: string, system?: string): ChatRequest {
  return {
    model: { provider, model },
    ...(system ? { system } : {}),
    messages: [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      { role: "user", content: [{ type: "text", text: "how are you" }] },
    ],
    params: {},
  };
}

async function failure(promise: Promise<unknown>): Promise<CoastError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CoastError);
    return error as CoastError;
  }
  throw new Error("expected a failure");
}

const usage = {
  input_tokens: 20,
  input_tokens_details: { cached_tokens: 4 },
  output_tokens: 9,
  output_tokens_details: { reasoning_tokens: 3 },
  total_tokens: 29,
};

describe("OpenAIResponsesProvider", () => {
  it("translates a Responses stream into canonical events", async () => {
    fake.handler = (_req, _body, res) =>
      sse(
        res,
        [
          { type: "response.created", response: { id: "resp_1", model: "gpt-5.5" } },
          { type: "response.reasoning_summary_text.delta", delta: "Greeting." },
          { type: "response.output_text.delta", delta: "Doing " },
          { type: "response.output_text.delta", delta: "well." },
          {
            type: "response.completed",
            response: { id: "resp_1", model: "gpt-5.5", usage, incomplete_details: null },
          },
        ],
        true,
      );
    const events = await collect(responses().chatStream(request("openai", "gpt-5.5", "Be brief")));

    expect(events).toEqual([
      { type: "start", id: "resp_1", model: { provider: "openai", model: "gpt-5.5" } },
      { type: "reasoning", text: "Greeting." },
      { type: "text", text: "Doing " },
      { type: "text", text: "well." },
      { type: "usage", usage: { inputTokens: 20, outputTokens: 9, cacheReadTokens: 4 } },
      { type: "finish", reason: "stop" },
    ]);
    expect(fake.last.url).toBe("/responses");
    expect(fake.last.body).toMatchObject({
      model: "gpt-5.5",
      stream: true,
      store: false,
      instructions: "Be brief",
      reasoning: { summary: "auto" },
      input: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "how are you" },
      ],
    });
  });

  it("asks for no reasoning summary from non-reasoning models", async () => {
    fake.handler = (_req, _body, res) =>
      sse(
        res,
        [{ type: "response.completed", response: { usage, incomplete_details: null } }],
        true,
      );
    await collect(responses().chatStream(request("openai", "gpt-4.1")));
    expect(fake.last.body.reasoning).toBeUndefined();
  });

  it("reports an incomplete response cut off by max tokens", async () => {
    fake.handler = (_req, _body, res) =>
      sse(
        res,
        [
          {
            type: "response.incomplete",
            response: { usage, incomplete_details: { reason: "max_output_tokens" } },
          },
        ],
        true,
      );
    const events = await collect(responses().chatStream(request("openai", "gpt-5.5")));
    expect(events.at(-1)).toEqual({ type: "finish", reason: "length" });
  });

  it("classifies a failed response", async () => {
    fake.handler = (_req, _body, res) =>
      sse(
        res,
        [
          {
            type: "response.failed",
            response: { error: { code: "rate_limit_exceeded", message: "slow down" } },
          },
        ],
        true,
      );
    const error = await failure(collect(responses().chatStream(request("openai", "gpt-5.5"))));
    expect(error.class).toBe("rate_limited");
  });
});

describe("ChatCompletionsProvider", () => {
  it("translates a Chat Completions stream, including reasoning_content", async () => {
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
      id: "chatcmpl-1",
      object: "chat.completion.chunk",
      model: "llama-4",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    fake.handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [
        chunk({ role: "assistant", reasoning_content: "Thinking." }),
        chunk({ content: "Fine, " }),
        chunk({ content: "thanks." }),
        chunk({}, "stop"),
        {
          id: "chatcmpl-1",
          model: "llama-4",
          choices: [],
          usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 },
        },
      ]) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
      res.end("data: [DONE]\n\n");
    };
    const events = await collect(compatible().chatStream(request("groq", "llama-4", "Be brief")));

    expect(events).toEqual([
      { type: "start", id: "chatcmpl-1", model: { provider: "groq", model: "llama-4" } },
      { type: "reasoning", text: "Thinking." },
      { type: "text", text: "Fine, " },
      { type: "text", text: "thanks." },
      { type: "usage", usage: { inputTokens: 15, outputTokens: 6, cacheReadTokens: 0 } },
      { type: "finish", reason: "stop" },
    ]);
    expect(fake.last.url).toBe("/chat/completions");
    expect(fake.last.headers.authorization).toBe("Bearer test-key");
    expect(fake.last.body).toMatchObject({
      model: "llama-4",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: "Be brief" },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "how are you" },
      ],
    });
  });

  it("maps content_filter to a refusal", async () => {
    fake.handler = (_req, _body, res) =>
      sse(res, [
        {
          id: "c",
          model: "m",
          choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }],
        },
      ]);
    const events = await collect(compatible().chatStream(request("groq", "m")));
    expect(events.at(-1)).toEqual({ type: "finish", reason: "refusal" });
  });

  it("lists models sorted by id", async () => {
    fake.handler = (_req, _body, res) =>
      json(res, 200, {
        object: "list",
        data: [
          { id: "zeta", object: "model" },
          { id: "alpha", object: "model", context_length: 131072 },
        ],
      });
    const models = await compatible().listModels();
    expect(models).toEqual([
      { ref: { provider: "groq", model: "alpha" }, contextWindow: 131072 },
      { ref: { provider: "groq", model: "zeta" } },
    ]);
  });

  it("can refuse to list models (Azure deployments)", async () => {
    const azure = new ChatCompletionsProvider({
      id: "azure",
      label: "Azure OpenAI",
      client: client(),
      canListModels: false,
    });
    expect((await failure(azure.listModels())).class).toBe("unsupported");
  });
});

describe("OpenAI error mapping", () => {
  const cases: Array<[number, Record<string, unknown>, string, Record<string, string>?]> = [
    [401, { error: { message: "bad key" } }, "auth"],
    [429, { error: { message: "slow down" } }, "rate_limited", { "retry-after": "2" }],
    [
      400,
      {
        error: {
          message: "This model's maximum context length is 8192 tokens",
          code: "context_length_exceeded",
        },
      },
      "context_too_long",
    ],
    [400, { error: { message: "bad temperature" } }, "invalid_request"],
    [503, { error: { message: "overloaded" } }, "unavailable"],
  ];

  for (const [status, body, expected, headers] of cases) {
    it(`maps HTTP ${status} to ${expected}`, async () => {
      fake.handler = (_req, _body, res) => json(res, status, body, headers);
      const error = await failure(collect(compatible().chatStream(request("groq", "m"))));
      expect(error.class).toBe(expected);
      expect(error.provider).toBe("groq");
      if (status === 401) expect(error.message).toContain("GROQ_API_KEY");
      if (status === 429) expect(error.retryAfterMs).toBe(2000);
    });
  }

  it("reports an unreachable server as a connection error", async () => {
    const offline = new ChatCompletionsProvider({
      id: "ollama",
      label: "Ollama (local)",
      client: new OpenAI({ apiKey: "x", baseURL: "http://127.0.0.1:9/v1", maxRetries: 0 }),
    });
    const error = await failure(collect(offline.chatStream(request("ollama", "llama3"))));
    expect(error.class).toBe("connection");
    expect(error.message).toContain("Ollama");
  });

  it("reports cancellation", async () => {
    fake.handler = (_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ id: "c", model: "m", choices: [{ index: 0, delta: { content: "a" } }] })}\n\n`,
      );
      // never ends: the client aborts
    };
    const controller = new AbortController();
    const seen: string[] = [];
    const error = await failure(
      (async () => {
        for await (const event of compatible().chatStream(
          request("groq", "m"),
          controller.signal,
        )) {
          seen.push(event.type);
          if (event.type === "text") controller.abort();
        }
      })(),
    );
    expect(error.class).toBe("cancelled");
    expect(seen).toContain("text");
  });
});
