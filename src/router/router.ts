import { CoastError } from "../core/errors.js";
import type { Message, ModelRef } from "../core/types.js";
import { formatModelRef } from "../core/types.js";
import { CATALOG, type ModelProfile, type Task } from "./catalog.js";
import { type Classification, classify } from "./classify.js";

export const POLICIES = ["balanced", "quality", "cheap", "fast", "local"] as const;
export type Policy = (typeof POLICIES)[number];

type Weights = { quality: number; cost: number; speed: number };

const WEIGHTS: Record<Policy, Weights> = {
  balanced: { quality: 1, cost: 0.25, speed: 0.1 },
  quality: { quality: 1, cost: 0.05, speed: 0.05 },
  cheap: { quality: 0.6, cost: 1, speed: 0.2 },
  fast: { quality: 0.6, cost: 0.2, speed: 1 },
  local: { quality: 1, cost: 0, speed: 0.2 },
};

const WARM_UP = [
  "hello",
  "```ts\nconst x = await f();\n``` TypeError in app.ts: fix this bug and add tests",
  "Prove that x^2 + 1 = 0 has no real solution, step by step",
  "Write a blog post. Summarize, extract JSON, translate into French, analyze the trade-offs",
];

/** Room left for the answer when checking that a request fits a context window. */
const OUTPUT_RESERVE = 8_000;

export type Candidate = {
  profile: ModelProfile;
  score: number;
  breakdown: { quality: number; cost: number; speed: number; fit: number };
};

export type Skipped = { ref: ModelRef; reason: string };

export type RouteDecision = {
  model: ModelRef;
  /** Next best models, tried in order if the first fails. Spread across providers. */
  fallbacks: ModelRef[];
  policy: Policy;
  classification: Classification;
  ranked: Candidate[];
  skipped: Skipped[];
  reasons: string[];
  /** Time spent deciding, in milliseconds. */
  elapsedMs: number;
};

/** Per-request limits on what the router may pick (from the caller or their plan). */
export type RouteConstraints = {
  /** Model refs or whole providers to leave out. */
  exclude?: readonly string[];
  /** Highest cost tier allowed (0–5). */
  maxCostTier?: number;
  /** Only these providers. */
  providers?: readonly string[];
};

export type RouteRequest = {
  messages: Message[];
  system?: string;
  policy?: Policy;
  constraints?: RouteConstraints;
};

export type RouterOptions = {
  catalog?: ModelProfile[];
  /** Which providers can be called. Undefined means all (a what-if view). */
  available?: ReadonlySet<string>;
  includeLocal?: boolean;
  exclude?: readonly string[];
  defaultPolicy?: Policy;
};

export function isPolicy(value: string): value is Policy {
  return (POLICIES as readonly string[]).includes(value);
}

/**
 * Picks a model for a request: classify the request, drop models that cannot serve
 * it, score the rest for the policy, and explain the choice. Pure and synchronous.
 */
export class Router {
  private readonly catalog: ModelProfile[];
  private readonly options: RouterOptions;
  private readonly excluded: ReadonlySet<string>;

  constructor(options: RouterOptions = {}) {
    this.catalog = options.catalog ?? CATALOG;
    this.options = options;
    this.excluded = new Set(options.exclude ?? []);
    // Compile and JIT the classifier now, so the first real request is as fast as the rest.
    for (const text of WARM_UP) classify([{ role: "user", content: [{ type: "text", text }] }]);
  }

  get models(): readonly ModelProfile[] {
    return this.catalog;
  }

  route(request: RouteRequest): RouteDecision {
    const started = performance.now();
    const policy = request.policy ?? this.options.defaultPolicy ?? "balanced";
    const c = classify(request.messages, request.system);
    const needed = c.estimatedTokens + OUTPUT_RESERVE;

    const skipped: Skipped[] = [];
    const ranked: Candidate[] = [];
    for (const profile of this.catalog) {
      const id = formatModelRef(profile.ref);
      const reason =
        this.skipReason(profile, id, policy, needed) ??
        constraintReason(profile, id, request.constraints);
      if (reason) {
        skipped.push({ ref: profile.ref, reason });
        continue;
      }
      ranked.push(score(profile, c, policy));
    }
    ranked.sort((a, b) => b.score - a.score);

    const best = ranked[0];
    if (!best) {
      throw new CoastError(
        "unsupported",
        `No model can take this request under the "${policy}" policy. ${summarizeSkips(skipped)}`,
      );
    }

    return {
      model: best.profile.ref,
      fallbacks: pickFallbacks(ranked),
      policy,
      classification: c,
      ranked,
      skipped,
      reasons: explain(best, ranked, c, policy),
      elapsedMs: performance.now() - started,
    };
  }

  private skipReason(
    profile: ModelProfile,
    id: string,
    policy: Policy,
    needed: number,
  ): string | undefined {
    if (this.excluded.has(id) || this.excluded.has(profile.ref.provider))
      return "excluded in config";
    if (policy === "local" && !profile.local) return "not local";
    if (profile.local && policy !== "local" && !this.options.includeLocal) {
      return "local models are off (router.include_local)";
    }
    const available = this.options.available;
    if (available && !available.has(profile.ref.provider)) {
      return `no credentials for ${profile.ref.provider}`;
    }
    if (needed > profile.contextWindow) {
      return `request (~${Math.round(needed / 1000)}K tokens) exceeds its ${Math.round(profile.contextWindow / 1000)}K context`;
    }
    return undefined;
  }
}

function constraintReason(
  profile: ModelProfile,
  id: string,
  constraints: RouteConstraints | undefined,
): string | undefined {
  if (!constraints) return undefined;
  if (constraints.exclude?.some((e) => e === id || e === profile.ref.provider)) {
    return "excluded by request";
  }
  if (constraints.maxCostTier !== undefined && profile.costTier > constraints.maxCostTier) {
    return `cost tier ${profile.costTier} is above the allowed ${constraints.maxCostTier}`;
  }
  if (constraints.providers && !constraints.providers.includes(profile.ref.provider)) {
    return "provider not in request's list";
  }
  return undefined;
}

function score(profile: ModelProfile, c: Classification, policy: Policy): Candidate {
  const w = WEIGHTS[policy];
  const primary = profile.strengths[c.task];
  const blended = c.secondary ? primary * 0.75 + profile.strengths[c.secondary] * 0.25 : primary;

  // Hard requests need a strong model; easy ones don't reward paying for one.
  const qualityWeight = w.quality * (0.5 + 0.5 * c.complexity);
  const quality = (blended / 10) * qualityWeight;

  // Shortfall: how far the model is below what the request's difficulty calls for.
  const required = 4 + c.complexity * 6;
  let fit = -Math.max(0, required - blended) * 0.15;
  if (c.needsReasoning && profile.reasoning) fit += 0.05;
  if (c.needsReasoning && !profile.reasoning) fit -= 0.08;
  if (c.sensitive && profile.local) fit += 0.15;

  const speedWeight = c.wantsSpeed ? Math.max(w.speed, 0.6) : w.speed;
  const cost = -(profile.costTier / 5) * w.cost;
  const speed = (profile.speedTier / 5) * speedWeight;

  return {
    profile,
    score: round(quality + cost + speed + fit),
    breakdown: { quality: round(quality), cost: round(cost), speed: round(speed), fit: round(fit) },
  };
}

function pickFallbacks(ranked: Candidate[]): ModelRef[] {
  const first = ranked[0];
  if (!first) return [];
  // Prefer other providers first: an outage or missing key usually hits a whole provider.
  const others = ranked.slice(1);
  const diverse = others.filter((c) => c.profile.ref.provider !== first.profile.ref.provider);
  const same = others.filter((c) => c.profile.ref.provider === first.profile.ref.provider);
  const order: Candidate[] = [];
  const seenProviders = new Set<string>();
  for (const c of diverse) {
    if (!seenProviders.has(c.profile.ref.provider)) {
      seenProviders.add(c.profile.ref.provider);
      order.push(c);
    }
  }
  return [...same.slice(0, 1), ...order].slice(0, 3).map((c) => c.profile.ref);
}

function explain(
  best: Candidate,
  ranked: Candidate[],
  c: Classification,
  policy: Policy,
): string[] {
  const level = c.complexity >= 0.6 ? "hard" : c.complexity >= 0.3 ? "moderate" : "simple";
  const reasons = [
    `Looks like a ${level} ${TASK_NAMES[c.task]} request${c.secondary ? ` with some ${TASK_NAMES[c.secondary]}` : ""}${c.signals.length ? ` (${c.signals.slice(0, 4).join(", ")})` : ""}.`,
  ];
  const p = best.profile;
  const bits = [`${TASK_NAMES[c.task]} ${p.strengths[c.task]}/10`];
  if (policy !== "quality") bits.push(`cost tier ${p.costTier}/5`);
  bits.push(`speed ${p.speedTier}/5`);
  reasons.push(`${p.label} scores best under "${policy}" (${bits.join(", ")}).`);
  const runnerUp = ranked[1];
  if (runnerUp) {
    reasons.push(`Next: ${runnerUp.profile.label} (${runnerUp.score} vs ${best.score}).`);
  }
  if (c.estimatedTokens > 50_000) {
    reasons.push(
      `Large request (~${Math.round(c.estimatedTokens / 1000)}K tokens) limited the choice to long-context models.`,
    );
  }
  if (c.sensitive) reasons.push("Request looks sensitive; local models get a boost when enabled.");
  return reasons;
}

const TASK_NAMES: Record<Task, string> = {
  code: "coding",
  reasoning: "reasoning/math",
  writing: "writing",
  analysis: "analysis",
  summarize: "summarization",
  extract: "extraction",
  translate: "translation",
  chat: "chat",
};

function summarizeSkips(skipped: Skipped[]): string {
  const reasons = [
    ...new Set(
      skipped.map((s) => s.reason.replace(/^no credentials for .*/, "missing credentials")),
    ),
  ];
  return reasons.length ? `Skipped because: ${reasons.join("; ")}.` : "";
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
