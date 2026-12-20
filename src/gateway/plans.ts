import type { Policy } from "../router/router.js";

/** Everything a plan controls about how a user may call the API. */
export type PlanLimits = {
  label: string;
  /** Chat requests per minute, per user (across all their keys). */
  requestsPerMinute: number;
  /** Input + output tokens per minute. */
  tokensPerMinute: number;
  /** Input + output tokens per UTC day. null = unlimited. */
  tokensPerDay: number | null;
  /** Requests in flight at once. */
  concurrentRequests: number;
  /** Router-only decisions (POST /v1/route) per minute. */
  routeCallsPerMinute: number;
  /** Request shape. */
  maxBodyBytes: number;
  maxMessages: number;
  maxMessageChars: number;
  maxTotalChars: number;
  maxSystemChars: number;
  maxOutputTokens: number;
  /** Most expensive model tier the plan may use (0–5). */
  maxCostTier: number;
  policies: readonly Policy[];
  /** May name a provider/model directly instead of routing. */
  explicitModels: boolean;
};

const ALL_POLICIES: readonly Policy[] = ["balanced", "quality", "cheap", "fast", "local"];

export const PLANS = {
  free: {
    label: "Free",
    requestsPerMinute: 20,
    tokensPerMinute: 40_000,
    tokensPerDay: 200_000,
    concurrentRequests: 2,
    routeCallsPerMinute: 60,
    maxBodyBytes: 256 * 1024,
    maxMessages: 100,
    maxMessageChars: 32_000,
    maxTotalChars: 128_000,
    maxSystemChars: 8_000,
    maxOutputTokens: 4_096,
    maxCostTier: 2,
    policies: ["balanced", "cheap", "fast"],
    explicitModels: true,
  },
  pro: {
    label: "Pro",
    requestsPerMinute: 120,
    tokensPerMinute: 400_000,
    tokensPerDay: 5_000_000,
    concurrentRequests: 8,
    routeCallsPerMinute: 600,
    maxBodyBytes: 1024 * 1024,
    maxMessages: 500,
    maxMessageChars: 200_000,
    maxTotalChars: 800_000,
    maxSystemChars: 50_000,
    maxOutputTokens: 32_000,
    maxCostTier: 5,
    policies: ALL_POLICIES,
    explicitModels: true,
  },
  enterprise: {
    label: "Enterprise",
    requestsPerMinute: 1_000,
    tokensPerMinute: 4_000_000,
    tokensPerDay: null,
    concurrentRequests: 64,
    routeCallsPerMinute: 6_000,
    maxBodyBytes: 4 * 1024 * 1024,
    maxMessages: 2_000,
    maxMessageChars: 1_000_000,
    maxTotalChars: 3_500_000,
    maxSystemChars: 200_000,
    maxOutputTokens: 128_000,
    maxCostTier: 5,
    policies: ALL_POLICIES,
    explicitModels: true,
  },
  /** For `coast serve --dev` on your own machine. */
  dev: {
    label: "Local development",
    requestsPerMinute: 1_000,
    tokensPerMinute: 10_000_000,
    tokensPerDay: null,
    concurrentRequests: 32,
    routeCallsPerMinute: 60_000,
    maxBodyBytes: 4 * 1024 * 1024,
    maxMessages: 2_000,
    maxMessageChars: 1_000_000,
    maxTotalChars: 3_500_000,
    maxSystemChars: 200_000,
    maxOutputTokens: 128_000,
    maxCostTier: 5,
    policies: ALL_POLICIES,
    explicitModels: true,
  },
} as const satisfies Record<string, PlanLimits>;

export type PlanId = keyof typeof PLANS;

export function planLimits(plan: string): PlanLimits {
  return (PLANS as Record<string, PlanLimits>)[plan] ?? PLANS.free;
}
