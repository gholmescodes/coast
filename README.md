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
coast models                                   # list Anthropic models
coast auth list                                # which provider keys are available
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

Providers: **Anthropic works today.** OpenAI, Gemini and OpenAI-compatible endpoints are next.

## Layout

```
src/
  cli/          the coast command: entry point, commands, terminal styling
  config/       config file loading and validation
  core/         canonical types (requests, stream events, models) and errors
  providers/    the Provider interface, presets, and (next) adapters
docs/           vision (COAST.md) and implementation plans
```

## Development

```bash
pnpm test        # vitest
pnpm typecheck   # tsc
pnpm check       # biome lint + format check
pnpm fix         # biome auto-fix
```
