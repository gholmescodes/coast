import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";
import type Anthropic from "@anthropic-ai/sdk";
import AnthropicVertex from "@anthropic-ai/vertex-sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI, { AzureOpenAI } from "openai";
import type { Config } from "../config/config.js";
import { CoastError } from "../core/errors.js";
import { AnthropicProvider, toCoastError as anthropicError } from "./anthropic.js";
import { GeminiProvider, geminiError } from "./gemini.js";
import { ChatCompletionsProvider, OpenAIResponsesProvider } from "./openai.js";
import type { Provider, ProviderKind } from "./provider.js";
import { PRESETS } from "./registry.js";

/** The default Azure OpenAI API version when neither config nor $OPENAI_API_VERSION sets one. */
const AZURE_API_VERSION = "2024-10-21";

/** Placeholder key for local servers, which ignore it (the OpenAI SDK insists on one). */
const NO_KEY = "not-needed";

type Settings = {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string | undefined;
  apiKey: string | undefined;
  apiKeyEnv: string | undefined;
  region: string | undefined;
  project: string | undefined;
  apiVersion: string | undefined;
  headers: Record<string, string> | undefined;
};

/** Merge a preset with the user's config for one provider id, and check credentials. */
export function providerSettings(
  id: string,
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
): Settings {
  const custom = config.providers[id];
  const preset = PRESETS[id];
  const kind = custom?.kind ?? preset?.kind;
  if (!kind) {
    const known = [...new Set([...Object.keys(PRESETS), ...Object.keys(config.providers)])];
    throw new CoastError(
      "config",
      `Unknown provider "${id}". Known providers: ${known.sort().join(", ")}.`,
    );
  }
  const label = preset?.label ?? id;
  const apiKeyEnv = custom?.api_key_env ?? preset?.apiKeyEnv;
  const apiKey = apiKeyEnv ? env[apiKeyEnv] || undefined : undefined;
  // A key is required when the user names a variable, or the preset's provider has no other way in.
  const keyRequired =
    custom?.api_key_env !== undefined || (preset?.apiKeyEnv && preset.keyRequired !== false);
  if (apiKeyEnv && keyRequired && !apiKey) {
    throw new CoastError("auth", `${label} needs a key: set $${apiKeyEnv}.`, { provider: id });
  }
  return {
    id,
    kind,
    label,
    baseUrl: custom?.base_url ?? preset?.baseUrl,
    apiKey,
    apiKeyEnv,
    region: custom?.region,
    project: custom?.project,
    apiVersion: custom?.api_version,
    headers: custom?.headers,
  };
}

export function createProvider(id: string, config: Config): Provider {
  const s = providerSettings(id, config);
  const authHint = s.apiKeyEnv ? `Check $${s.apiKeyEnv}.` : undefined;
  const common = { id: s.id, label: s.label, ...(authHint ? { authHint } : {}) };

  switch (s.kind) {
    case "anthropic":
      return new AnthropicProvider({
        id,
        ...(s.apiKey ? { apiKey: s.apiKey } : {}),
        ...(s.baseUrl ? { baseUrl: s.baseUrl } : {}),
      });

    case "bedrock":
      return build(id, "bedrock", () => {
        const client = new AnthropicBedrock({
          ...(s.region ? { awsRegion: s.region } : {}),
          ...(s.baseUrl ? { baseURL: s.baseUrl } : {}),
        });
        // Same Messages API surface; the adapter only uses beta.messages.stream.
        return new AnthropicProvider({
          id,
          platform: "bedrock",
          client: client as unknown as Anthropic,
        });
      });

    case "vertex":
      return build(id, "vertex", () => {
        const client = new AnthropicVertex({
          ...(s.region ? { region: s.region } : {}),
          ...(s.project ? { projectId: s.project } : {}),
          ...(s.baseUrl ? { baseURL: s.baseUrl } : {}),
        });
        return new AnthropicProvider({
          id,
          platform: "vertex",
          client: client as unknown as Anthropic,
        });
      });

    case "openai":
      return new OpenAIResponsesProvider({
        ...common,
        client: new OpenAI({
          apiKey: s.apiKey ?? NO_KEY,
          ...(s.baseUrl ? { baseURL: s.baseUrl } : {}),
          ...(s.headers ? { defaultHeaders: s.headers } : {}),
        }),
      });

    case "azure_openai": {
      const endpoint = s.baseUrl ?? process.env.AZURE_OPENAI_ENDPOINT;
      if (!endpoint) {
        throw new CoastError(
          "config",
          `${s.label} needs an endpoint: set $AZURE_OPENAI_ENDPOINT or base_url in config.`,
          { provider: id },
        );
      }
      return new ChatCompletionsProvider({
        ...common,
        kind: "azure_openai",
        canListModels: false,
        extensionKey: "azure",
        client: new AzureOpenAI({
          endpoint,
          ...(s.apiKey ? { apiKey: s.apiKey } : {}),
          apiVersion: s.apiVersion ?? process.env.OPENAI_API_VERSION ?? AZURE_API_VERSION,
          ...(s.headers ? { defaultHeaders: s.headers } : {}),
        }),
      });
    }

    case "openai_compatible": {
      if (!s.baseUrl) {
        throw new CoastError("config", `Provider "${id}" needs base_url in config.`, {
          provider: id,
        });
      }
      return new ChatCompletionsProvider({
        ...common,
        client: new OpenAI({
          apiKey: s.apiKey ?? NO_KEY,
          baseURL: s.baseUrl,
          ...(s.headers ? { defaultHeaders: s.headers } : {}),
        }),
      });
    }

    case "gemini":
      return build(id, "gemini", () => {
        return new GeminiProvider({
          ...common,
          client: new GoogleGenAI({
            ...(s.apiKey ? { apiKey: s.apiKey } : {}),
            ...(s.baseUrl || s.headers
              ? {
                  httpOptions: {
                    ...(s.baseUrl ? { baseUrl: s.baseUrl } : {}),
                    ...(s.headers ? { headers: s.headers } : {}),
                  },
                }
              : {}),
          }),
        });
      });

    case "gemini_vertex":
      return build(id, "gemini", () => {
        const project = s.project ?? process.env.GOOGLE_CLOUD_PROJECT;
        if (!project) {
          throw new CoastError(
            "config",
            `${s.label} needs a project: set $GOOGLE_CLOUD_PROJECT or project in config.`,
            { provider: id },
          );
        }
        return new GeminiProvider({
          ...common,
          kind: "gemini_vertex",
          authHint: "Run `gcloud auth application-default login`.",
          client: new GoogleGenAI({
            vertexai: true,
            project,
            location: s.region ?? process.env.GOOGLE_CLOUD_LOCATION ?? "global",
          }),
        });
      });
  }
}

/** SDK constructors can throw (missing region, project, credentials); classify that. */
function build(
  id: string,
  family: "bedrock" | "vertex" | "gemini",
  make: () => Provider,
): Provider {
  try {
    return make();
  } catch (error) {
    if (error instanceof CoastError) throw error;
    if (family === "gemini") throw geminiError(error, { id, label: PRESETS[id]?.label ?? id });
    throw anthropicError(error, id, family);
  }
}
