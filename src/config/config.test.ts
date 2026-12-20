import { describe, expect, it } from "vitest";
import { configPath, parseConfig } from "./config.js";

describe("parseConfig", () => {
  it("accepts an empty file", () => {
    expect(parseConfig("")).toEqual({ aliases: {}, providers: {} });
  });

  it("parses providers and aliases", () => {
    const config = parseConfig(`
default_model = "anthropic/claude-sonnet-5-5"
[aliases]
fast = "openai/gpt-5-mini"
[providers.local]
kind = "openai_compatible"
base_url = "http://localhost:11434/v1"
`);
    expect(config.default_model).toBe("anthropic/claude-sonnet-5-5");
    expect(config.aliases.fast).toBe("openai/gpt-5-mini");
    expect(config.providers.local?.kind).toBe("openai_compatible");
  });

  it("reports every problem with its path", () => {
    const run = () =>
      parseConfig(`
defualt_model = "x"
[providers.bad]
kind = "nope"
`);
    expect(run).toThrow(/providers\.bad\.kind/);
    expect(run).toThrow(/defualt_model/);
  });
});

describe("configPath", () => {
  it("honours COAST_CONFIG", () => {
    expect(configPath({ COAST_CONFIG: "/tmp/c.toml" })).toBe("/tmp/c.toml");
  });
});
