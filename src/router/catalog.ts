import type { ModelRef } from "../core/types.js";

/** What a request is mostly asking for. The router scores models per category. */
export const TASKS = [
  "code",
  "reasoning",
  "writing",
  "analysis",
  "summarize",
  "extract",
  "translate",
  "chat",
] as const;

export type Task = (typeof TASKS)[number];

/** 0–10 per task: how good a model is at it, relative to the other models here. */
export type Strengths = Record<Task, number>;

export type ModelProfile = {
  ref: ModelRef;
  label: string;
  contextWindow: number;
  strengths: Strengths;
  /** 0 (free/local) to 5 (most expensive). Used when no dollar price is known. */
  costTier: number;
  /** 1 (slow, long thinking) to 5 (fastest). */
  speedTier: number;
  /** Thinks before answering; better on multi-step problems. */
  reasoning: boolean;
  local?: boolean;
  /** USD per million tokens, only where known. Never guessed. */
  pricing?: { input: number; output: number };
};

function s(
  code: number,
  reasoning: number,
  writing: number,
  analysis: number,
  summarize: number,
  extract: number,
  translate: number,
  chat: number,
): Strengths {
  return { code, reasoning, writing, analysis, summarize, extract, translate, chat };
}

function ref(id: string): ModelRef {
  const slash = id.indexOf("/");
  return { provider: id.slice(0, slash), model: id.slice(slash + 1) };
}

/**
 * The built-in catalog. Strengths, cost and speed tiers are Coast's editorial starting
 * points, not benchmarks: tune them (or add models) under [router.models] in config.
 * Claude prices are Anthropic's list prices; other providers carry tiers only.
 * Non-Anthropic model IDs change often; check them with `coast models <provider>`.
 */
export const CATALOG: ModelProfile[] = [
  // Anthropic
  {
    ref: ref("anthropic/claude-fable-5-2"),
    label: "Claude Fable 5.2",
    contextWindow: 1_000_000,
    strengths: s(10, 10, 10, 10, 9, 9, 9, 8),
    costTier: 5,
    speedTier: 1,
    reasoning: true,
    pricing: { input: 8, output: 40 },
  },
  {
    ref: ref("anthropic/claude-opus-5-5"),
    label: "Claude Opus 5.5",
    contextWindow: 1_000_000,
    strengths: s(10, 9, 9, 10, 9, 9, 9, 8),
    costTier: 4,
    speedTier: 2,
    reasoning: true,
    pricing: { input: 4, output: 20 },
  },
  {
    ref: ref("anthropic/claude-sonnet-5-5"),
    label: "Claude Sonnet 5.5",
    contextWindow: 1_000_000,
    strengths: s(9, 8, 8, 8, 8, 9, 8, 8),
    costTier: 3,
    speedTier: 3,
    reasoning: true,
    pricing: { input: 2, output: 10 },
  },
  {
    ref: ref("anthropic/claude-haiku-5-5"),
    label: "Claude Haiku 5.5",
    contextWindow: 1_000_000,
    strengths: s(7, 6, 6, 6, 8, 8, 7, 7),
    costTier: 1,
    speedTier: 5,
    reasoning: true,
    pricing: { input: 0.1, output: 0.5 },
  },

  // OpenAI
  {
    ref: ref("openai/gpt-5"),
    label: "GPT-5",
    contextWindow: 400_000,
    strengths: s(9, 9, 8, 9, 8, 8, 8, 7),
    costTier: 3,
    speedTier: 2,
    reasoning: true,
  },
  {
    ref: ref("openai/gpt-5-mini"),
    label: "GPT-5 mini",
    contextWindow: 400_000,
    strengths: s(7, 7, 6, 7, 7, 8, 7, 7),
    costTier: 2,
    speedTier: 4,
    reasoning: true,
  },
  {
    ref: ref("openai/gpt-5-nano"),
    label: "GPT-5 nano",
    contextWindow: 400_000,
    strengths: s(5, 5, 5, 5, 6, 7, 6, 6),
    costTier: 1,
    speedTier: 5,
    reasoning: true,
  },

  // Google
  {
    ref: ref("google/gemini-2.5-pro"),
    label: "Gemini 2.5 Pro",
    contextWindow: 1_000_000,
    strengths: s(8, 9, 8, 9, 9, 8, 9, 7),
    costTier: 3,
    speedTier: 2,
    reasoning: true,
  },
  {
    ref: ref("google/gemini-2.5-flash"),
    label: "Gemini 2.5 Flash",
    contextWindow: 1_000_000,
    strengths: s(7, 7, 7, 7, 8, 8, 8, 7),
    costTier: 1,
    speedTier: 5,
    reasoning: true,
  },
  {
    ref: ref("google/gemini-2.5-flash-lite"),
    label: "Gemini 2.5 Flash-Lite",
    contextWindow: 1_000_000,
    strengths: s(5, 5, 5, 5, 7, 7, 7, 6),
    costTier: 1,
    speedTier: 5,
    reasoning: false,
  },

  // Open-weight, hosted
  {
    ref: ref("deepseek/deepseek-reasoner"),
    label: "DeepSeek Reasoner",
    contextWindow: 128_000,
    strengths: s(8, 9, 6, 7, 6, 6, 6, 5),
    costTier: 1,
    speedTier: 1,
    reasoning: true,
  },
  {
    ref: ref("deepseek/deepseek-chat"),
    label: "DeepSeek Chat",
    contextWindow: 128_000,
    strengths: s(8, 6, 6, 6, 7, 7, 7, 7),
    costTier: 1,
    speedTier: 3,
    reasoning: false,
  },
  {
    ref: ref("groq/llama-3.3-70b-versatile"),
    label: "Llama 3.3 70B on Groq",
    contextWindow: 128_000,
    strengths: s(6, 5, 6, 5, 7, 7, 6, 7),
    costTier: 1,
    speedTier: 5,
    reasoning: false,
  },
  {
    ref: ref("mistral/codestral-latest"),
    label: "Codestral",
    contextWindow: 256_000,
    strengths: s(8, 5, 4, 5, 5, 6, 4, 5),
    costTier: 1,
    speedTier: 4,
    reasoning: false,
  },
  {
    ref: ref("xai/grok-4"),
    label: "Grok 4",
    contextWindow: 256_000,
    strengths: s(8, 9, 7, 8, 7, 7, 7, 7),
    costTier: 3,
    speedTier: 2,
    reasoning: true,
  },

  // Local
  {
    ref: ref("ollama/llama3.2"),
    label: "Llama 3.2 (local)",
    contextWindow: 128_000,
    strengths: s(4, 3, 5, 4, 6, 5, 5, 6),
    costTier: 0,
    speedTier: 3,
    reasoning: false,
    local: true,
  },
  {
    ref: ref("ollama/qwen2.5-coder"),
    label: "Qwen 2.5 Coder (local)",
    contextWindow: 32_000,
    strengths: s(6, 4, 3, 4, 4, 5, 4, 4),
    costTier: 0,
    speedTier: 3,
    reasoning: false,
    local: true,
  },
];
