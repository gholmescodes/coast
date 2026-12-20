import type { ProviderKind } from "./provider.js";

export type ProviderPreset = {
  kind: ProviderKind;
  label: string;
  /** Environment variable that holds the key, if the provider needs one. */
  apiKeyEnv?: string;
  baseUrl?: string;
};

/** Built-in providers. Users can add more (any OpenAI-compatible endpoint) in config. */
export const PRESETS: Record<string, ProviderPreset> = {
  anthropic: { kind: "anthropic", label: "Anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" },
  openai: { kind: "openai", label: "OpenAI", apiKeyEnv: "OPENAI_API_KEY" },
  google: { kind: "gemini", label: "Google Gemini", apiKeyEnv: "GEMINI_API_KEY" },
  openrouter: {
    kind: "openai_compatible",
    label: "OpenRouter",
    apiKeyEnv: "OPENROUTER_API_KEY",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  ollama: {
    kind: "openai_compatible",
    label: "Ollama (local)",
    baseUrl: "http://localhost:11434/v1",
  },
};
