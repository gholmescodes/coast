import { GoogleGenAI } from "@google/genai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CoastError } from "../core/errors.js";
import type { ChatRequest } from "../core/types.js";
import { collect, FakeServer, json, sse } from "../testing/fake-server.js";
import { buildGeminiConfig, GeminiProvider } from "./gemini.js";

const fake = new FakeServer();
beforeAll(() => fake.start());
afterAll(() => fake.stop());

function provider(): GeminiProvider {
  return new GeminiProvider({
    id: "google",
    label: "Google Gemini",
    authHint: "Check $GEMINI_API_KEY.",
    client: new GoogleGenAI({
      apiKey: "test-key",
      httpOptions: { baseUrl: fake.url, retryOptions: { attempts: 1 } },
    }),
  });
}

function request(model: string, system?: string): ChatRequest {
  return {
    model: { provider: "google", model },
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

describe("GeminiProvider.chatStream", () => {
  it("translates a Gemini stream, splitting thoughts from text", async () => {
    const chunk = (parts: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
      responseId: "r1",
      modelVersion: "gemini-3-pro",
      candidates: [{ content: { role: "model", parts }, index: 0, ...extra }],
    });
    fake.handler = (_req, _body, res) =>
      sse(res, [
        chunk([{ text: "Considering.", thought: true }]),
        chunk([{ text: "Very " }]),
        chunk([{ text: "well." }], { finishReason: "STOP" }),
        {
          ...chunk([]),
          usageMetadata: {
            promptTokenCount: 11,
            candidatesTokenCount: 4,
            thoughtsTokenCount: 6,
            cachedContentTokenCount: 2,
          },
        },
      ]);
    const events = await collect(provider().chatStream(request("gemini-3-pro", "Be brief")));

    expect(events).toEqual([
      { type: "start", id: "r1", model: { provider: "google", model: "gemini-3-pro" } },
      { type: "reasoning", text: "Considering." },
      { type: "text", text: "Very " },
      { type: "text", text: "well." },
      { type: "usage", usage: { inputTokens: 11, outputTokens: 10, cacheReadTokens: 2 } },
      { type: "finish", reason: "stop" },
    ]);
    expect(fake.last.url).toContain("gemini-3-pro:streamGenerateContent");
    expect(fake.last.body).toMatchObject({
      contents: [
        { role: "user", parts: [{ text: "hi" }] },
        { role: "model", parts: [{ text: "hello" }] },
        { role: "user", parts: [{ text: "how are you" }] },
      ],
      systemInstruction: { parts: [{ text: "Be brief" }] },
      generationConfig: { thinkingConfig: { includeThoughts: true } },
    });
  });

  it("maps a safety stop to a refusal and MAX_TOKENS to length", async () => {
    fake.handler = (_req, _body, res) =>
      sse(res, [{ candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] }]);
    expect((await collect(provider().chatStream(request("gemini-3-pro")))).at(-1)).toEqual({
      type: "finish",
      reason: "refusal",
    });
    fake.handler = (_req, _body, res) =>
      sse(res, [
        { candidates: [{ content: { parts: [{ text: "x" }] }, finishReason: "MAX_TOKENS" }] },
      ]);
    expect((await collect(provider().chatStream(request("gemini-3-pro")))).at(-1)).toEqual({
      type: "finish",
      reason: "length",
    });
  });

  it("does not ask older models for thoughts", () => {
    expect(buildGeminiConfig(request("gemini-2.0-flash")).thinkingConfig).toBeUndefined();
    expect(buildGeminiConfig(request("gemini-2.5-flash")).thinkingConfig).toEqual({
      includeThoughts: true,
    });
  });
});

describe("Gemini error mapping", () => {
  it("treats an invalid API key as an auth error", async () => {
    fake.handler = (_req, _body, res) =>
      json(res, 400, {
        error: {
          code: 400,
          message: "API key not valid. Please pass a valid API key.",
          status: "INVALID_ARGUMENT",
          details: [{ reason: "API_KEY_INVALID" }],
        },
      });
    const error = await failure(collect(provider().chatStream(request("gemini-3-pro"))));
    expect(error.class).toBe("auth");
    expect(error.message).toContain("GEMINI_API_KEY");
  });

  it("maps 429 and 503", async () => {
    fake.handler = (_req, _body, res) =>
      json(res, 429, { error: { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" } });
    expect((await failure(collect(provider().chatStream(request("gemini-3-pro"))))).class).toBe(
      "rate_limited",
    );
    fake.handler = (_req, _body, res) =>
      json(res, 503, { error: { code: 503, message: "overloaded", status: "UNAVAILABLE" } });
    expect((await failure(collect(provider().chatStream(request("gemini-3-pro"))))).class).toBe(
      "unavailable",
    );
  });
});

describe("GeminiProvider.listModels", () => {
  it("lists chat models without the models/ prefix", async () => {
    fake.handler = (_req, _body, res) =>
      json(res, 200, {
        models: [
          {
            name: "models/gemini-3-pro",
            displayName: "Gemini 3 Pro",
            inputTokenLimit: 1048576,
            supportedGenerationMethods: ["generateContent", "countTokens"],
          },
          {
            name: "models/text-embedding-005",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      });
    const models = await provider().listModels();
    expect(models).toEqual([
      {
        ref: { provider: "google", model: "gemini-3-pro" },
        displayName: "Gemini 3 Pro",
        contextWindow: 1048576,
      },
    ]);
  });
});
