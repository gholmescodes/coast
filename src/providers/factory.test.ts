import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../config/config.js";
import { CoastError } from "../core/errors.js";
import { createProvider, providerSettings } from "./factory.js";
import { PRESETS } from "./registry.js";

const empty = parseConfig("");

function classOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CoastError);
    return (error as CoastError).class;
  }
  return "ok";
}

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Give every preset what it needs, with fake values. */
function stubAllCredentials(): void {
  for (const preset of Object.values(PRESETS)) {
    if (preset.apiKeyEnv) vi.stubEnv(preset.apiKeyEnv, "test-key");
  }
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("CLOUD_ML_REGION", "us-east5");
  vi.stubEnv("ANTHROPIC_VERTEX_PROJECT_ID", "test-project");
  vi.stubEnv("GOOGLE_CLOUD_PROJECT", "test-project");
  vi.stubEnv("AZURE_OPENAI_ENDPOINT", "https://example.openai.azure.com");
}

describe("createProvider", () => {
  it("builds every preset, with the kind the preset declares", () => {
    stubAllCredentials();
    for (const [id, preset] of Object.entries(PRESETS)) {
      const provider = createProvider(id, empty);
      expect(provider.id, id).toBe(id);
      expect(provider.kind, id).toBe(preset.kind);
    }
  });

  it("names the missing key variable", () => {
    vi.stubEnv("GROQ_API_KEY", "");
    try {
      createProvider("groq", empty);
      expect.unreachable();
    } catch (error) {
      expect((error as CoastError).class).toBe("auth");
      expect((error as CoastError).message).toContain("$GROQ_API_KEY");
    }
  });

  it("builds local servers and Anthropic without a key", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    for (const id of ["ollama", "lmstudio", "vllm", "llamacpp", "anthropic"]) {
      expect(
        classOf(() => createProvider(id, empty)),
        id,
      ).toBe("ok");
    }
  });

  it("requires base_url for a custom OpenAI-compatible provider", () => {
    const config = parseConfig(`
[providers.mine]
kind = "openai_compatible"
`);
    expect(classOf(() => createProvider("mine", config))).toBe("config");
  });

  it("requires an Azure endpoint and a Vertex project", () => {
    vi.stubEnv("AZURE_OPENAI_API_KEY", "test-key");
    vi.stubEnv("AZURE_OPENAI_ENDPOINT", "");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "");
    expect(classOf(() => createProvider("azure", empty))).toBe("config");
    expect(classOf(() => createProvider("google-vertex", empty))).toBe("config");
  });

  it("lets config override a preset and add new providers", () => {
    vi.stubEnv("WORK_KEY", "k");
    const config = parseConfig(`
[providers.ollama]
kind = "openai_compatible"
base_url = "http://gpu-box:11434/v1"

[providers.work-azure]
kind = "azure_openai"
base_url = "https://work.openai.azure.com"
api_key_env = "WORK_KEY"
api_version = "2025-04-01-preview"
`);
    expect(providerSettings("ollama", config).baseUrl).toBe("http://gpu-box:11434/v1");
    expect(createProvider("work-azure", config).kind).toBe("azure_openai");
  });

  it("rejects unknown providers with the known list", () => {
    expect(() => createProvider("nope", empty)).toThrow(/Known providers: .*groq.*openai/);
  });
});
