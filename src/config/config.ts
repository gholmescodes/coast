import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";
import { CoastError } from "../core/errors.js";
import { PROVIDER_KINDS } from "../providers/provider.js";

const ProviderConfig = z
  .object({
    kind: z.enum(PROVIDER_KINDS),
    base_url: z.url().optional(),
    api_key_env: z.string().optional(),
    /** Bedrock / Vertex region (e.g. us-east-1, global). */
    region: z.string().optional(),
    /** Google Cloud project for Vertex. */
    project: z.string().optional(),
    /** Azure OpenAI API version. */
    api_version: z.string().optional(),
    /** Extra HTTP headers, e.g. OpenRouter attribution. */
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const Score = z.number().min(0).max(10);
const TaskScores = z
  .object({
    code: Score,
    reasoning: Score,
    writing: Score,
    analysis: Score,
    summarize: Score,
    extract: Score,
    translate: Score,
    chat: Score,
  })
  .partial()
  .strict();

/** Tune a catalog model, or add one (a new model needs context_window). */
const RouterModel = z
  .object({
    label: z.string().optional(),
    context_window: z.number().int().positive().optional(),
    strengths: TaskScores.optional(),
    cost_tier: z.number().min(0).max(5).optional(),
    speed_tier: z.number().min(1).max(5).optional(),
    reasoning: z.boolean().optional(),
    local: z.boolean().optional(),
  })
  .strict();

const RouterConfig = z
  .object({
    policy: z.enum(["balanced", "quality", "cheap", "fast", "local"]).optional(),
    /** Let the router pick local models (they must be pulled and running). */
    include_local: z.boolean().optional(),
    /** Model refs or whole providers the router must never pick. */
    exclude: z.array(z.string()).optional(),
    models: z.record(z.string(), RouterModel).optional(),
  })
  .strict();

const PromptsConfig = z
  .object({
    /** Prepended to every request's system prompt. */
    base: z.string().optional(),
    /** Added when the router classifies a request as this task. */
    tasks: z.partialRecord(TaskScores.keyof(), z.string()).optional(),
  })
  .strict();

const ConfigSchema = z
  .object({
    default_model: z.string().optional(),
    aliases: z.record(z.string(), z.string()).default({}),
    providers: z.record(z.string(), ProviderConfig).default({}),
    router: RouterConfig.optional(),
    prompts: PromptsConfig.optional(),
  })
  .strict();

export type Config = z.infer<typeof ConfigSchema>;

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COAST_CONFIG) return env.COAST_CONFIG;
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "coast", "config.toml");
}

/** Parse and validate config text, reporting every problem at once with its path. */
export function parseConfig(text: string, source = "config"): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    throw new CoastError("config", `${source}: invalid TOML: ${(error as Error).message}`);
  }
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new CoastError("config", `${source} has problems:\n${issues}`);
  }
  return result.data;
}

/** Load config from disk. A missing file means an empty config, not an error. */
export async function loadConfig(path = configPath()): Promise<Config> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseConfig("", path);
    throw error;
  }
  return parseConfig(text, path);
}
