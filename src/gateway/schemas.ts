import { z } from "zod";
import { POLICIES } from "../router/router.js";
import type { PlanLimits } from "./plans.js";

/**
 * Request shapes. Every field is listed: unknown fields are rejected, so callers
 * learn about typos and unsupported features immediately instead of being ignored.
 * Size limits come from the caller's plan.
 */

const MODEL = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:\-/]*$/,
    "must look like provider/model, an alias, or auto[/policy]",
  );

const METADATA = z
  .record(
    z
      .string()
      .min(1)
      .max(64)
      .regex(/^[\w.-]+$/, "keys use letters, digits, _ . -"),
    z.string().max(512),
  )
  .refine((m) => Object.keys(m).length <= 16, "at most 16 metadata keys");

const END_USER = z.string().min(1).max(128);

function routing(limits: PlanLimits) {
  return z
    .object({
      policy: z.enum(POLICIES).optional(),
      /** Models or providers to keep out of this request. */
      exclude: z.array(z.string().min(1).max(128)).max(32).optional(),
      /** Cap the cost tier (0–5) for this request, below the plan's own cap. */
      max_cost_tier: z.number().int().min(0).max(limits.maxCostTier).optional(),
    })
    .strict();
}

function textContent(limits: PlanLimits) {
  return z.union([
    z.string().max(limits.maxMessageChars),
    z
      .array(
        z
          .object({ type: z.literal("text"), text: z.string().max(limits.maxMessageChars) })
          .strict(),
      )
      .min(1)
      .max(64),
  ]);
}

function conversationChecks<
  T extends { messages: Array<{ role: string; content: string | Array<{ text: string }> }> },
>(limits: PlanLimits) {
  return (body: T, ctx: z.RefinementCtx) => {
    let total = 0;
    for (const message of body.messages) {
      total +=
        typeof message.content === "string"
          ? message.content.length
          : message.content.reduce((n, p) => n + p.text.length, 0);
    }
    if (total > limits.maxTotalChars) {
      ctx.addIssue({
        code: "custom",
        path: ["messages"],
        message: `conversation is ${total} characters; your plan allows ${limits.maxTotalChars}`,
      });
    }
    const last = body.messages.at(-1);
    if (last && last.role !== "user") {
      ctx.addIssue({
        code: "custom",
        path: ["messages", body.messages.length - 1, "role"],
        message: "the last message must be from the user",
      });
    }
    if (
      last &&
      (typeof last.content === "string"
        ? last.content
        : last.content.map((p) => p.text).join("")
      ).trim() === ""
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["messages", body.messages.length - 1, "content"],
        message: "the last message is empty",
      });
    }
  };
}

/** POST /v1/chat: Coast's native chat API. */
export function chatSchema(limits: PlanLimits) {
  return z
    .object({
      model: MODEL.optional(),
      messages: z
        .array(
          z.object({ role: z.enum(["user", "assistant"]), content: textContent(limits) }).strict(),
        )
        .min(1)
        .max(limits.maxMessages),
      system: z.string().max(limits.maxSystemChars).optional(),
      stream: z.boolean().optional(),
      max_tokens: z.number().int().min(1).max(limits.maxOutputTokens).optional(),
      temperature: z.number().min(0).max(2).optional(),
      top_p: z.number().gt(0).max(1).optional(),
      stop: z.array(z.string().min(1).max(64)).max(4).optional(),
      routing: routing(limits).optional(),
      metadata: METADATA.optional(),
      /** Your own end user's id, for attribution in usage. Not sent to providers. */
      user: END_USER.optional(),
    })
    .strict()
    .superRefine(conversationChecks(limits));
}

export type ChatBody = z.infer<ReturnType<typeof chatSchema>>;

/** POST /v1/route: the router as a product. Decides; calls no model. */
export function routeSchema(limits: PlanLimits) {
  return z
    .object({
      prompt: z.string().min(1).max(limits.maxMessageChars).optional(),
      messages: z
        .array(
          z.object({ role: z.enum(["user", "assistant"]), content: textContent(limits) }).strict(),
        )
        .min(1)
        .max(limits.maxMessages)
        .optional(),
      system: z.string().max(limits.maxSystemChars).optional(),
      routing: routing(limits).optional(),
      /** Only consider these providers (e.g. the ones you have accounts with). */
      providers: z.array(z.string().min(1).max(64)).max(32).optional(),
      /** Return the full ranking and skipped list (larger response). */
      explain: z.boolean().optional(),
    })
    .strict()
    .refine((b) => (b.prompt === undefined) !== (b.messages === undefined), {
      message: "send exactly one of prompt or messages",
    });
}

export type RouteBody = z.infer<ReturnType<typeof routeSchema>>;

/**
 * POST /v1/chat/completions: OpenAI-compatible, so existing OpenAI SDKs can point at
 * Coast. Features Coast doesn't support yet (tools, images, n > 1, logprobs) are
 * rejected with a clear message rather than silently dropped.
 */
export function openAIChatSchema(limits: PlanLimits) {
  const part = z
    .object({ type: z.literal("text"), text: z.string().max(limits.maxMessageChars) })
    .strict();
  const content = z.union([z.string().max(limits.maxMessageChars), z.array(part).min(1).max(64)]);
  return z
    .object({
      model: MODEL,
      messages: z
        .array(
          z
            .object({
              role: z.enum(["system", "developer", "user", "assistant"]),
              content,
              name: z.string().max(64).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(limits.maxMessages),
      stream: z.boolean().optional(),
      stream_options: z.object({ include_usage: z.boolean().optional() }).strict().optional(),
      max_tokens: z.number().int().min(1).max(limits.maxOutputTokens).optional(),
      max_completion_tokens: z.number().int().min(1).max(limits.maxOutputTokens).optional(),
      temperature: z.number().min(0).max(2).optional(),
      top_p: z.number().gt(0).max(1).optional(),
      stop: z
        .union([z.string().min(1).max(64), z.array(z.string().min(1).max(64)).max(4)])
        .optional(),
      n: z.literal(1).optional(),
      user: END_USER.optional(),
      metadata: METADATA.optional(),
    })
    .strict()
    .superRefine((body, ctx) => {
      const turns = body.messages.filter((m) => m.role === "user" || m.role === "assistant");
      if (turns.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["messages"],
          message: "needs at least one user message",
        });
        return;
      }
      conversationChecks(limits)({ messages: turns }, ctx);
    });
}

export type OpenAIChatBody = z.infer<ReturnType<typeof openAIChatSchema>>;

/** Fields people commonly send to OpenAI that Coast does not support yet, with a hint. */
export const UNSUPPORTED_OPENAI_FIELDS: Record<string, string> = {
  tools: "tool calling is not supported yet",
  tool_choice: "tool calling is not supported yet",
  functions: "function calling is not supported yet",
  function_call: "function calling is not supported yet",
  response_format: "structured output is not supported yet",
  logprobs: "logprobs are not supported",
  top_logprobs: "logprobs are not supported",
  logit_bias: "logit_bias is not supported",
  presence_penalty: "presence_penalty is not supported",
  frequency_penalty: "frequency_penalty is not supported",
  seed: "seed is not supported",
  audio: "audio is not supported",
  modalities: "only text is supported",
  prediction: "predicted outputs are not supported",
  reasoning_effort: "set reasoning through routing, not reasoning_effort",
  parallel_tool_calls: "tool calling is not supported yet",
  service_tier: "service_tier is not supported",
  store: "store is not supported",
  web_search_options: "web search is not supported yet",
};

/** Cache compiled schemas per plan: building zod schemas per request would cost more than routing. */
export function cached<T>(build: (limits: PlanLimits) => T): (limits: PlanLimits) => T {
  const cache = new WeakMap<PlanLimits, T>();
  return (limits) => {
    let schema = cache.get(limits);
    if (!schema) {
      schema = build(limits);
      cache.set(limits, schema);
    }
    return schema;
  };
}

/** Readable zod issues: `messages.2.role: the last message must be from the user`. */
export function describeIssues(error: z.ZodError): { message: string; param: string | null } {
  const first = error.issues[0];
  const where = (issue: z.core.$ZodIssue) => issue.path.join(".") || "body";
  const message = error.issues
    .slice(0, 5)
    .map((issue) =>
      issue.code === "unrecognized_keys"
        ? `${where(issue)}: unknown field${issue.keys.length > 1 ? "s" : ""} ${issue.keys.map((k) => `"${k}"`).join(", ")}`
        : `${where(issue)}: ${issue.message}`,
    )
    .join("; ");
  // For an unknown field, point at the field itself (e.g. "temprature"), not its parent.
  const param = !first
    ? null
    : first.code === "unrecognized_keys"
      ? [...first.path, first.keys[0]].join(".")
      : where(first);
  return { message, param };
}
