import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/config.js";
import { parseModelRef } from "../core/types.js";
import { providerSettings } from "../providers/factory.js";
import { PRESETS } from "../providers/registry.js";
import { CATALOG, type ModelProfile, TASKS } from "./catalog.js";
import { Router } from "./router.js";

/**
 * Providers that look callable from this machine, judged from env vars and credential
 * files only (no network), so it is cheap enough to run on every start.
 */
export function availableProviders(
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Set<string> {
  const ids = new Set([...Object.keys(PRESETS), ...Object.keys(config.providers)]);
  const available = new Set<string>();
  const has = (...names: string[]) => names.some((name) => Boolean(env[name]));

  for (const id of ids) {
    try {
      providerSettings(id, config, env);
    } catch {
      continue; // a required key is missing
    }
    const kind = config.providers[id]?.kind ?? PRESETS[id]?.kind;
    const custom = config.providers[id];
    let ok: boolean;
    switch (kind) {
      case "anthropic":
        ok =
          has("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN") ||
          Boolean(custom?.api_key_env) ||
          existsSync(join(env.XDG_CONFIG_HOME || join(home, ".config"), "anthropic"));
        break;
      case "bedrock":
        ok =
          (has("AWS_REGION", "AWS_DEFAULT_REGION") || Boolean(custom?.region)) &&
          (has("AWS_BEARER_TOKEN_BEDROCK", "AWS_PROFILE", "AWS_ACCESS_KEY_ID") ||
            existsSync(join(home, ".aws", "credentials")));
        break;
      case "vertex":
        ok = has("ANTHROPIC_VERTEX_PROJECT_ID") || Boolean(custom?.project);
        break;
      case "gemini_vertex":
        ok = has("GOOGLE_CLOUD_PROJECT") || Boolean(custom?.project);
        break;
      case "azure_openai":
        ok = has("AZURE_OPENAI_ENDPOINT") || Boolean(custom?.base_url);
        break;
      default:
        ok = true; // key-based providers passed providerSettings; local ones need none
    }
    if (ok) available.add(id);
  }
  return available;
}

/** The catalog with the user's [router.models] tuning applied. */
export function tunedCatalog(config: Config): ModelProfile[] {
  const overrides = config.router?.models ?? {};
  const byId = new Map(CATALOG.map((p) => [`${p.ref.provider}/${p.ref.model}`, p]));
  const result = CATALOG.map((profile) => ({ ...profile, strengths: { ...profile.strengths } }));
  const index = new Map(result.map((p) => [`${p.ref.provider}/${p.ref.model}`, p]));

  for (const [id, o] of Object.entries(overrides)) {
    let profile = index.get(id);
    if (!profile) {
      if (!o.context_window) continue; // new models must say how much they can read
      const neutral = Object.fromEntries(TASKS.map((t) => [t, 5])) as ModelProfile["strengths"];
      profile = {
        ref: parseModelRef(id),
        label: o.label ?? id,
        contextWindow: o.context_window,
        strengths: neutral,
        costTier: 2,
        speedTier: 3,
        reasoning: false,
      };
      result.push(profile);
      index.set(id, profile);
    }
    if (o.label) profile.label = o.label;
    if (o.context_window) profile.contextWindow = o.context_window;
    if (o.cost_tier !== undefined) profile.costTier = o.cost_tier;
    if (o.speed_tier !== undefined) profile.speedTier = o.speed_tier;
    if (o.reasoning !== undefined) profile.reasoning = o.reasoning;
    if (o.local !== undefined) profile.local = o.local;
    if (o.cost_tier !== undefined && byId.get(id)?.pricing) delete profile.pricing;
    Object.assign(profile.strengths, o.strengths ?? {});
  }
  return result;
}

/**
 * A router for this config. `whatIf` ignores credentials, to see where requests
 * would go if every provider were set up.
 */
export function buildRouter(config: Config, options: { whatIf?: boolean } = {}): Router {
  const r = config.router;
  return new Router({
    catalog: tunedCatalog(config),
    ...(options.whatIf ? {} : { available: availableProviders(config) }),
    ...(r?.include_local !== undefined ? { includeLocal: r.include_local } : {}),
    ...(r?.exclude ? { exclude: r.exclude } : {}),
    ...(r?.policy ? { defaultPolicy: r.policy } : {}),
  });
}
