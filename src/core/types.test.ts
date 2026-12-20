import { describe, expect, it } from "vitest";
import { CoastError } from "./errors.js";
import { formatModelRef, parseModelRef } from "./types.js";

describe("parseModelRef", () => {
  it("splits provider and model on the first slash", () => {
    expect(parseModelRef("openrouter/meta/llama-4")).toEqual({
      provider: "openrouter",
      model: "meta/llama-4",
    });
  });

  it("round-trips through formatModelRef", () => {
    expect(formatModelRef(parseModelRef("anthropic/claude-sonnet-5-5"))).toBe(
      "anthropic/claude-sonnet-5-5",
    );
  });

  it.each(["gpt-5", "/model", "provider/", ""])("rejects %j", (value) => {
    expect(() => parseModelRef(value)).toThrow(CoastError);
  });
});
