import type { ProviderKind } from "./provider.js";

export type ProviderPreset = {
  kind: ProviderKind;
  label: string;
  /** Environment variable that holds the key, if the provider takes one. */
  apiKeyEnv?: string;
  /** False when the SDK can find credentials another way (ant login, AWS, gcloud). */
  keyRequired?: boolean;
  baseUrl?: string;
  /** Runs on this machine; no key needed. */
  local?: boolean;
  /** Where credentials come from when there is no single key variable. */
  credentials?: { env: string[]; note: string };
};

/**
 * Built-in providers: every route Coast can reach a model by. Users can add more
 * (any OpenAI-compatible endpoint, a second Azure resource, ...) in config.
 */
export const PRESETS: Record<string, ProviderPreset> = {
  // Claude
  anthropic: {
    kind: "anthropic",
    label: "Anthropic",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    keyRequired: false,
    credentials: {
      env: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
      note: "or `ant auth login`",
    },
  },
  bedrock: {
    kind: "bedrock",
    label: "Claude on Bedrock",
    credentials: {
      env: ["AWS_BEARER_TOKEN_BEDROCK", "AWS_PROFILE", "AWS_ACCESS_KEY_ID"],
      note: "AWS credential chain; set AWS_REGION",
    },
  },
  vertex: {
    kind: "vertex",
    label: "Claude on Vertex",
    credentials: {
      env: ["GOOGLE_APPLICATION_CREDENTIALS"],
      note: "or gcloud ADC; set ANTHROPIC_VERTEX_PROJECT_ID, CLOUD_ML_REGION",
    },
  },

  // OpenAI
  openai: { kind: "openai", label: "OpenAI", apiKeyEnv: "OPENAI_API_KEY" },
  azure: {
    kind: "azure_openai",
    label: "Azure OpenAI",
    apiKeyEnv: "AZURE_OPENAI_API_KEY",
    credentials: { env: ["AZURE_OPENAI_API_KEY"], note: "set AZURE_OPENAI_ENDPOINT" },
  },

  // Google
  google: { kind: "gemini", label: "Google Gemini", apiKeyEnv: "GEMINI_API_KEY" },
  "google-vertex": {
    kind: "gemini_vertex",
    label: "Gemini on Vertex",
    credentials: {
      env: ["GOOGLE_APPLICATION_CREDENTIALS"],
      note: "or gcloud ADC; set GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION",
    },
  },

  // Hosted OpenAI-compatible
  openrouter: compatible("OpenRouter", "OPENROUTER_API_KEY", "https://openrouter.ai/api/v1"),
  groq: compatible("Groq", "GROQ_API_KEY", "https://api.groq.com/openai/v1"),
  together: compatible("Together AI", "TOGETHER_API_KEY", "https://api.together.xyz/v1"),
  fireworks: compatible("Fireworks", "FIREWORKS_API_KEY", "https://api.fireworks.ai/inference/v1"),
  deepseek: compatible("DeepSeek", "DEEPSEEK_API_KEY", "https://api.deepseek.com/v1"),
  xai: compatible("xAI", "XAI_API_KEY", "https://api.x.ai/v1"),
  mistral: compatible("Mistral", "MISTRAL_API_KEY", "https://api.mistral.ai/v1"),
  cerebras: compatible("Cerebras", "CEREBRAS_API_KEY", "https://api.cerebras.ai/v1"),
  perplexity: compatible("Perplexity", "PERPLEXITY_API_KEY", "https://api.perplexity.ai"),

  // Local OpenAI-compatible servers
  ollama: local("Ollama", "http://localhost:11434/v1"),
  lmstudio: local("LM Studio", "http://localhost:1234/v1"),
  vllm: local("vLLM", "http://localhost:8000/v1"),
  llamacpp: local("llama.cpp", "http://localhost:8080/v1"),
};

function compatible(label: string, apiKeyEnv: string, baseUrl: string): ProviderPreset {
  return { kind: "openai_compatible", label, apiKeyEnv, baseUrl };
}

function local(label: string, baseUrl: string): ProviderPreset {
  return { kind: "openai_compatible", label: `${label} (local)`, baseUrl, local: true };
}
