# Coast

The operating layer for AI. Phase 1 is **Coast CLI**: chat with any model from your terminal.

## Setup

Requires Node 22+ and pnpm.

```bash
pnpm install
pnpm build
node dist/cli/main.js --help
```

Run from source without building: `pnpm dev -- --help`.

## Commands

```bash
coast                                          # interactive chat (default: anthropic/claude-opus-5-5)
coast "explain monads in one paragraph"        # one-shot answer
git diff | coast "write a commit message"      # piped input is added to the prompt
coast -m anthropic/claude-haiku-5-5 "hi"       # pick a model (or an alias from config)
coast models openai                            # list a provider's models (default: anthropic)
coast route "fix this TypeError"                # where would this go, and why (no model called)
coast route --all                              # route the built-in sample requests
coast route --bench                            # routing speed vs the 20ms budget
coast -m auto "..."                             # let the router pick (auto/quality, auto/cheap, auto/fast, auto/local)
coast serve                                    # gateway + router playground on http://127.0.0.1:7878
coast auth list                                # where each provider's credentials come from
coast config path                              # where the config file lives
coast config check                             # validate the config
```

Config lives at `~/.config/coast/config.toml` (override with `$COAST_CONFIG`):

```toml
default_model = "anthropic/claude-sonnet-5-5"

[aliases]
smart = "anthropic/claude-opus-5-5"

[providers.local]
kind = "openai_compatible"
base_url = "http://localhost:11434/v1"
```

Provider keys come from environment variables (see `.env.example`). For Anthropic, `ant auth login`
works too, with no key needed.

Inside interactive chat: `/model <provider/model>`, `/new`, `/system <text>`, `/usage`, `/help`,
`/exit`. Ctrl-C stops a response.

Providers (`coast auth list` shows them all):

| Route                      | Provider ids                                                                                          | Credentials                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Claude API                 | `anthropic`                                                                                           | `ANTHROPIC_API_KEY` or `ant auth login`          |
| Claude on Bedrock / Vertex | `bedrock`, `vertex`                                                                                   | AWS credential chain / gcloud ADC                |
| OpenAI (Responses API)     | `openai`                                                                                              | `OPENAI_API_KEY`                                 |
| Azure OpenAI               | `azure`                                                                                               | `AZURE_OPENAI_API_KEY` + `AZURE_OPENAI_ENDPOINT` |
| Gemini / Gemini on Vertex  | `google`, `google-vertex`                                                                             | `GEMINI_API_KEY` / gcloud ADC                    |
| Hosted OpenAI-compatible   | `openrouter`, `groq`, `together`, `fireworks`, `deepseek`, `xai`, `mistral`, `cerebras`, `perplexity` | `<NAME>_API_KEY`                                 |
| Local                      | `ollama`, `lmstudio`, `vllm`, `llamacpp`                                                              | none                                             |

Any other OpenAI-compatible server: add `[providers.<id>]` with `kind = "openai_compatible"` and
`base_url`. Config can also set `region`, `project`, `api_version` and `headers` per provider.

## Layout

```
src/
  cli/          the coast command: entry point, commands, terminal styling
  config/       config file loading and validation
  core/         canonical types (requests, stream events, models) and errors
  providers/    the Provider interface, presets, factory, and one adapter per protocol
  testing/      a fake HTTP server for offline adapter tests
docs/           vision (COAST.md) and implementation plans
```

## Development

```bash
pnpm test        # vitest
pnpm typecheck   # tsc
pnpm check       # biome lint + format check
pnpm fix         # biome auto-fix
```
