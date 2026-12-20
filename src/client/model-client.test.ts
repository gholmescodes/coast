import { describe, expect, it } from "vitest";
import { parseConfig } from "../config/config.js";
import { CoastError } from "../core/errors.js";
import { createProvider, DEFAULT_MODEL, DirectClient } from "./model-client.js";

const config = parseConfig(`
default_model = "smart"
[aliases]
smart = "anthropic/claude-opus-5-5"
[providers.groq]
kind = "openai_compatible"
base_url = "https://api.groq.com/openai/v1"
`);

describe("DirectClient.resolve", () => {
  it("uses an explicit model", () => {
    expect(new DirectClient(config).resolve("anthropic/claude-haiku-5-5")).toEqual({
      provider: "anthropic",
      model: "claude-haiku-5-5",
    });
  });

  it("falls back to default_model and expands aliases", () => {
    expect(new DirectClient(config).resolve(undefined).model).toBe("claude-opus-5-5");
  });

  it("uses the built-in default when nothing is configured", () => {
    const empty = new DirectClient(parseConfig(""));
    expect(`anthropic/${empty.resolve(undefined).model}`).toBe(DEFAULT_MODEL);
  });
});

describe("createProvider", () => {
  it("builds the Anthropic provider", () => {
    expect(createProvider("anthropic", config).kind).toBe("anthropic");
  });

  it("rejects unknown providers with the known list", () => {
    expect(() => createProvider("nope", config)).toThrow(/Known providers: .*anthropic/);
  });

  it("says clearly when a provider kind is not supported yet", () => {
    try {
      createProvider("groq", config);
      expect.unreachable();
    } catch (error) {
      expect((error as CoastError).class).toBe("unsupported");
    }
  });

  it("requires the key variable a provider names", () => {
    const withEnv = parseConfig(`
[providers.work]
kind = "anthropic"
api_key_env = "COAST_TEST_MISSING_KEY"
`);
    expect(() => createProvider("work", withEnv)).toThrow(CoastError);
  });
});
