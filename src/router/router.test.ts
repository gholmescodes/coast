import { describe, expect, it } from "vitest";
import { SAMPLES } from "../cli/commands/route.js";
import { parseConfig } from "../config/config.js";
import type { Message } from "../core/types.js";
import { formatModelRef } from "../core/types.js";
import { classify } from "./classify.js";
import { composeSystem } from "./prompts.js";
import { Router } from "./router.js";
import { availableProviders, tunedCatalog } from "./setup.js";

function user(text: string): Message[] {
  return [{ role: "user", content: [{ type: "text", text }] }];
}

function pick(
  router: Router,
  text: string,
  policy?: "balanced" | "quality" | "cheap" | "fast" | "local",
) {
  const d = router.route({ messages: user(text), ...(policy ? { policy } : {}) });
  return { id: formatModelRef(d.model), d };
}

describe("classify", () => {
  const cases: Array<[string, string]> = [
    ["hey there!", "chat"],
    ["```py\ndef f(x):\n    return x\n```\nwhy does this fail with TypeError?", "code"],
    ["Prove that the square root of 2 is irrational.", "reasoning"],
    ["Write a short poem about the sea", "writing"],
    ["Compare Postgres and MySQL: pros and cons for our analytics workload", "analysis"],
    ["tl;dr this article please", "summarize"],
    ["Extract all dates from this text as JSON", "extract"],
    ["Translate 'good night' into Spanish", "translate"],
  ];
  for (const [text, task] of cases) {
    it(`sees "${text.slice(0, 30)}…" as ${task}`, () => {
      expect(classify(user(text)).task).toBe(task);
    });
  }

  it("rates hard requests as complex and greetings as trivial", () => {
    const hard = classify(
      user(
        "Design a distributed, production-ready job queue. Cover failure modes, consistency and edge cases in depth.",
      ),
    );
    expect(hard.complexity).toBeGreaterThanOrEqual(0.6);
    expect(hard.needsReasoning).toBe(true);
    expect(classify(user("hi")).complexity).toBeLessThanOrEqual(0.1);
  });

  it("estimates tokens across system, history and prompt", () => {
    const c = classify(
      [
        { role: "user", content: [{ type: "text", text: "a".repeat(3500) }] },
        { role: "assistant", content: [{ type: "text", text: "b".repeat(3500) }] },
        { role: "user", content: [{ type: "text", text: "c".repeat(3500) }] },
      ],
      "d".repeat(3500),
    );
    expect(c.estimatedTokens).toBe(4000);
  });

  it("flags secrets and requests for speed", () => {
    expect(classify(user("here is my api key, is it valid?")).sensitive).toBe(true);
    expect(classify(user("quick: what's 2+2")).wantsSpeed).toBe(true);
  });
});

describe("Router", () => {
  const router = new Router();

  it("sends trivial chat to a fast, cheap model", () => {
    const { d } = pick(router, "hello!");
    const chosen = d.ranked[0]?.profile;
    expect(chosen?.costTier).toBeLessThanOrEqual(1);
    expect(chosen?.speedTier).toBe(5);
  });

  it("sends hard analysis to a top-tier model", () => {
    const { d } = pick(router, SAMPLES["system design"] ?? "");
    expect(d.ranked[0]?.profile.strengths.analysis).toBeGreaterThanOrEqual(9);
  });

  it("sends proofs to a reasoning model", () => {
    const { d } = pick(router, SAMPLES.math ?? "");
    expect(d.ranked[0]?.profile.reasoning).toBe(true);
    expect(d.ranked[0]?.profile.strengths.reasoning).toBeGreaterThanOrEqual(9);
  });

  it("lets policy move the choice: quality costs more than cheap", () => {
    const text = SAMPLES["bug fix"] ?? "";
    const quality = pick(router, text, "quality").d.ranked[0]?.profile;
    const cheap = pick(router, text, "cheap").d.ranked[0]?.profile;
    expect(quality?.costTier).toBeGreaterThan(cheap?.costTier ?? 0);
  });

  it("only considers providers with credentials", () => {
    const limited = new Router({ available: new Set(["openai"]) });
    const { id, d } = pick(limited, "hello");
    expect(id.startsWith("openai/")).toBe(true);
    expect(d.skipped.some((s) => s.reason === "no credentials for anthropic")).toBe(true);
  });

  it("drops models whose context window is too small", () => {
    const huge = "x ".repeat(800_000); // ~460K tokens
    const { d } = pick(router, `Summarize this:\n${huge}`);
    expect(d.ranked.every((c) => c.profile.contextWindow >= 460_000)).toBe(true);
    expect(d.skipped.some((s) => s.reason.includes("exceeds"))).toBe(true);
  });

  it("keeps local models out unless enabled, and uses only them under the local policy", () => {
    expect(pick(router, "hi").d.ranked.some((c) => c.profile.local)).toBe(false);
    const local = new Router({ includeLocal: true });
    expect(pick(local, "hi", "local").d.ranked.every((c) => c.profile.local)).toBe(true);
  });

  it("respects exclusions and explains an empty result", () => {
    const none = new Router({ available: new Set(["nobody"]) });
    expect(() => none.route({ messages: user("hi") })).toThrow(/missing credentials/);
    const noAnthropic = new Router({ exclude: ["anthropic"] });
    expect(pick(noAnthropic, "hi").id.startsWith("anthropic/")).toBe(false);
  });

  it("spreads fallbacks across providers", () => {
    const { d } = pick(router, SAMPLES["system design"] ?? "");
    expect(d.fallbacks.length).toBeGreaterThanOrEqual(2);
    const providers = new Set(d.fallbacks.map((f) => f.provider));
    expect(providers.size).toBeGreaterThanOrEqual(2);
  });

  it("explains its choice", () => {
    const { d } = pick(router, SAMPLES["bug fix"] ?? "");
    expect(d.reasons[0]).toMatch(/coding/);
    expect(d.reasons[1]).toContain(d.ranked[0]?.profile.label ?? "?");
  });

  // Each request is timed 5 times and the fastest kept: that removes pauses caused by
  // other processes (tests share the CPU) but still catches real slowdowns, e.g. work
  // that grows with prompt size. The strict wall-clock check is `coast route --bench`.
  it("decides in well under 20ms for every kind of request, even a 2 MB one", () => {
    for (const [name, text] of Object.entries(SAMPLES)) {
      const request = { messages: user(text) };
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        router.route(request);
        best = Math.min(best, performance.now() - t);
      }
      expect(best, name).toBeLessThan(5);
    }
  });
});

describe("router config", () => {
  it("tunes catalog models and adds new ones", () => {
    const config = parseConfig(`
[router.models."anthropic/claude-haiku-5-5"]
strengths = { code = 10 }
cost_tier = 0

[router.models."groq/kimi-k2"]
context_window = 128000
strengths = { code = 8 }
`);
    const catalog = tunedCatalog(config);
    const haiku = catalog.find((m) => m.ref.model === "claude-haiku-5-5");
    expect(haiku?.strengths.code).toBe(10);
    expect(haiku?.pricing).toBeUndefined();
    expect(catalog.find((m) => m.ref.model === "kimi-k2")?.strengths.code).toBe(8);
    // the built-in catalog is untouched
    expect(
      tunedCatalog(parseConfig("")).find((m) => m.ref.model === "claude-haiku-5-5")?.strengths.code,
    ).toBe(7);
  });

  it("detects available providers from the environment only", () => {
    const empty = parseConfig("");
    const none = availableProviders(empty, {}, "/nonexistent");
    expect(none.has("openai")).toBe(false);
    expect(none.has("anthropic")).toBe(false);
    expect(none.has("ollama")).toBe(true);
    const some = availableProviders(
      empty,
      { OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "y" },
      "/nonexistent",
    );
    expect(some.has("openai")).toBe(true);
    expect(some.has("anthropic")).toBe(true);
    expect(some.has("groq")).toBe(false);
  });
});

describe("composeSystem", () => {
  it("layers base, task guidance, then the caller's prompt", () => {
    const prompts = { base: "You work for Acme.", tasks: { code: "Prefer TypeScript." } };
    expect(composeSystem(prompts, "code", "Be terse.")).toBe(
      "You work for Acme.\n\nPrefer TypeScript.\n\nBe terse.",
    );
    expect(composeSystem(prompts, "chat", undefined)).toBe("You work for Acme.");
    expect(composeSystem(undefined, "code", undefined)).toBeUndefined();
  });
});
