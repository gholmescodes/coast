import { describe, expect, it } from "vitest";
import type { ChatDraft, ModelClient } from "../client/model-client.js";
import { parseConfig } from "../config/config.js";
import { CoastError } from "../core/errors.js";
import type { ModelRef, StreamEvent } from "../core/types.js";
import { formatModelRef, parseModelRef } from "../core/types.js";
import { collect } from "../testing/fake-server.js";
import { RoutedClient } from "./routed-client.js";
import { Router } from "./router.js";

/** A ModelClient whose models fail or answer as told, recording what they were sent. */
class ScriptedClient implements ModelClient {
  calls: Array<{ model: string; system: string | undefined }> = [];
  constructor(private readonly behavior: Record<string, "ok" | CoastError | "fail-midstream">) {}
  resolve(selector: string | undefined): ModelRef {
    return parseModelRef(selector ?? "anthropic/claude-opus-5-5");
  }
  async *stream(ref: ModelRef, draft: ChatDraft): AsyncIterable<StreamEvent> {
    const id = formatModelRef(ref);
    this.calls.push({ model: id, system: draft.system });
    const behavior = this.behavior[id] ?? "ok";
    if (behavior instanceof CoastError) throw behavior;
    yield { type: "start", id: "1", model: ref };
    yield { type: "text", text: `from ${id}` };
    if (behavior === "fail-midstream") throw new CoastError("unavailable", "dropped");
    yield { type: "finish", reason: "stop" };
  }
  async models() {
    return [];
  }
}

const router = new Router({ available: new Set(["anthropic", "openai", "google"]) });
const draft: ChatDraft = {
  messages: [{ role: "user", content: [{ type: "text", text: "hello there" }] }],
};

function client(behavior: Record<string, "ok" | CoastError | "fail-midstream">, configText = "") {
  const direct = new ScriptedClient(behavior);
  return { direct, routed: new RoutedClient(parseConfig(configText), { direct, router }) };
}

describe("RoutedClient.resolve", () => {
  it("understands auto and auto/<policy>", () => {
    const { routed } = client({});
    expect(routed.resolve("auto")).toEqual({ provider: "auto", model: "balanced" });
    expect(routed.resolve("auto/cheap")).toEqual({ provider: "auto", model: "cheap" });
    expect(() => routed.resolve("auto/turbo")).toThrow(/Unknown routing policy/);
    expect(routed.resolve("openai/gpt-5").provider).toBe("openai");
  });

  it("uses default_model and aliases", () => {
    const { routed } = client({}, 'default_model = "smart"\n[aliases]\nsmart = "auto/quality"');
    expect(routed.resolve(undefined)).toEqual({ provider: "auto", model: "quality" });
  });
});

describe("RoutedClient.stream", () => {
  it("announces the route, then streams the chosen model", async () => {
    const { routed, direct } = client({});
    const events = await collect(routed.stream(routed.resolve("auto"), draft));
    expect(events[0]?.type).toBe("route");
    expect(direct.calls).toHaveLength(1);
    expect(events.some((e) => e.type === "text")).toBe(true);
  });

  it("falls back to the next model when one fails before streaming", async () => {
    const first = formatModelRef(router.route({ messages: draft.messages }).model);
    const { routed, direct } = client({
      [first]: new CoastError("rate_limited", "slow down"),
    });
    const events = await collect(routed.stream(routed.resolve("auto"), draft));
    expect(direct.calls.length).toBe(2);
    const fallback = events.find((e) => e.type === "route" && e.fallbackFrom);
    expect(fallback).toBeDefined();
    expect(events.at(-1)).toEqual({ type: "finish", reason: "stop" });
  });

  it("does not fall back on a bad request, or after text has streamed", async () => {
    const first = formatModelRef(router.route({ messages: draft.messages }).model);
    const bad = client({ [first]: new CoastError("invalid_request", "nope") });
    await expect(collect(bad.routed.stream(bad.routed.resolve("auto"), draft))).rejects.toThrow(
      "nope",
    );
    expect(bad.direct.calls).toHaveLength(1);

    const mid = client({ [first]: "fail-midstream" });
    await expect(collect(mid.routed.stream(mid.routed.resolve("auto"), draft))).rejects.toThrow(
      "dropped",
    );
    expect(mid.direct.calls).toHaveLength(1);
  });

  it("injects the configured system prompts", async () => {
    const { routed, direct } = client(
      {},
      '[prompts]\nbase = "You are Coast."\n[prompts.tasks]\nchat = "Be warm."',
    );
    await collect(routed.stream(routed.resolve("auto"), { ...draft, system: "Answer in French." }));
    expect(direct.calls[0]?.system).toBe("You are Coast.\n\nBe warm.\n\nAnswer in French.");

    await collect(routed.stream(routed.resolve("openai/gpt-5"), draft));
    expect(direct.calls[1]?.system).toBe("You are Coast.");
  });
});
