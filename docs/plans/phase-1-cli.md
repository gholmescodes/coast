# Phase 1 plan: Coast CLI

Status: **proposed, awaiting approval** (2026-12-20). Nothing here is implemented yet.

Companion to `docs/COAST.md` §2.2 and §9.

> **2026-12-20: TypeScript only.** Coast is built in TypeScript, not Rust. The UX, layering
> (core → providers → `ModelClient` → CLI), security rules, and milestones below still apply. Read
> the Rust snippets as interface sketches. The actual layout is one package under `src/` (`core`,
> `config`, `providers`, `cli`), using commander, zod, smol-toml, picocolors, Biome, and vitest.

## 1. The feature and its purpose

`coast` is a terminal client for chatting with any AI model. A developer installs one binary, adds
a provider key, and chats with Claude, GPT, Gemini, or any OpenAI-compatible model, either
interactively or from scripts and pipes.

It is Coast's first product and its first surface. Its provider layer becomes the router's and the
gateway's provider layer, and the CLI later hosts the local runtime. So it is built properly, but
only with what chatting needs.

## 2. User experience

```bash
coast auth add anthropic           # prompts for the key (hidden input), stores it in the OS keychain
coast auth list                    # providers, where each key comes from (keychain / env), never the key
coast models                       # models across configured providers: context, price, capabilities
coast models --provider openai

coast                              # interactive chat with the default model
coast chat -m openai/gpt-5.2       # interactive chat with a specific model
coast chat "explain this error" < log.txt   # one-shot; stdin is attached as context
git diff | coast chat -m anthropic/claude-sonnet-5-5 "write a commit message"

coast chat --continue              # resume the most recent conversation
coast history                      # list conversations
coast history show <id>
coast chat --resume <id>
coast config path | check | edit
```

Inside interactive chat:

| Command          | Does                                                           |
| ---------------- | -------------------------------------------------------------- |
| `/model <ref>`   | Switch model mid-conversation (context carries over)           |
| `/models`        | Pick from available models                                     |
| `/new`           | Start a new conversation                                       |
| `/system <text>` | Set the system prompt                                          |
| `/usage`         | Tokens and estimated cost for this conversation                |
| `/info`          | Current model: provider, context window, capabilities, pricing |
| `/copy`          | Copy the last answer                                           |
| `/help`, `/exit` |                                                                |

- Responses stream as they arrive, rendered as readable Markdown (code blocks highlighted,
  wrapped to the terminal width).
- `Ctrl-C` cancels the current response and keeps the conversation; a second `Ctrl-C` at an empty
  prompt exits.
- Under each answer, one dim line: `anthropic/claude-sonnet-5-5 · 812 in / 340 out · $0.0042 · 2.1s`.
- Multi-line input (`Alt-Enter` / `Shift-Enter` for a new line), input history, paste.
- When stdout is not a TTY, only the raw answer text is written, so `coast` composes with other tools.

Model references are `provider/model`. Config can define a default model and short aliases
(`fast`, `smart`) that are plain shortcuts in Phase 1 and become router policies in Phase 2.

## 3. Architecture

### 3.1 Workspace layout

A small Cargo workspace. Crates are split only where Phase 2 and 3 will reuse them.

```
coast-1/
  Cargo.toml                 workspace
  crates/
    coast-core/              canonical types, errors, model refs. No I/O.
    coast-providers/         Provider trait, adapters, registry, SSE parsing, model metadata table
    coast-cli/               the `coast` binary: commands, chat UI, sessions, credentials, config
  docs/
    COAST.md
    plans/phase-1-cli.md
    DECISIONS.md             new, starts with the decisions in §6 below
  tests/fixtures/            recorded provider responses (requests, streams, errors)
```

The router (Phase 2) arrives as `coast-router`, and the gateway (Phase 3) as `coast-gateway`; both
depend on `coast-core` and `coast-providers`, unchanged.

### 3.2 Core types (`coast-core`)

```rust
pub struct ModelRef { provider: ProviderId, model: String }          // "anthropic/claude-sonnet-5-5"
pub enum ModelSelector { Exact(ModelRef), Alias(String) /*, Auto — Phase 2 */ }

pub struct ChatRequest {
    pub model: ModelRef,
    pub system: Option<String>,
    pub messages: Vec<Message>,           // role + Vec<ContentPart> (text now; images later)
    pub params: SamplingParams,           // max_tokens, temperature, top_p, stop — all optional
    pub extensions: Extensions,           // provider-namespaced passthrough
}

pub enum StreamEvent {
    Start { id: String, model: ModelRef },
    TextDelta(String),
    ReasoningDelta(String),               // shown dimmed / collapsible when a model emits it
    Usage(Usage),                         // input, output, cache read/write tokens
    Finish(FinishReason),
}

pub struct CoastError { pub class: ErrorClass, pub message: String,
                        pub provider: Option<ProviderId>, pub retry_after: Option<Duration> }
pub enum ErrorClass { RateLimited, Unavailable, Timeout, Connection,      // retryable
                      Auth, Unsupported, ContextTooLong,                  // fallback-eligible (Phase 2)
                      InvalidRequest, ContentFiltered, Cancelled }        // terminal
```

### 3.3 Providers (`coast-providers`)

```rust
#[async_trait]
pub trait Provider: Send + Sync {
    fn id(&self) -> &ProviderId;
    async fn list_models(&self) -> Result<Vec<ModelInfo>, CoastError>;
    async fn chat_stream(&self, req: ChatRequest, cancel: CancellationToken)
        -> Result<BoxStream<'static, Result<StreamEvent, CoastError>>, CoastError>;
}
```

Adapters in Phase 1:

| Adapter             | Covers                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic`         | Anthropic Messages API                                                                                                                 |
| `openai`            | OpenAI Chat Completions                                                                                                                |
| `openai_compatible` | Same adapter with a configurable base URL and quirk flags: OpenRouter, Groq, xAI, DeepSeek, Mistral, Together, Ollama, LM Studio, vLLM |
| `gemini`            | Google Gemini API                                                                                                                      |

Each adapter: request translation, SSE stream parsing, usage extraction, HTTP status and
provider-error mapping to `ErrorClass` (including `retry-after`). `ModelInfo` merges the
provider's model list with a bundled metadata table (context window, prices, capabilities);
unknown values are shown as unknown.

The `ProviderRegistry` builds adapter instances from config. Adding a provider is one adapter
module plus a registry entry; the CLI does not change.

### 3.4 The seam for Phase 2 and 3

The CLI never calls a `Provider` directly. It calls:

```rust
#[async_trait]
pub trait ModelClient {
    async fn stream(&self, selector: &ModelSelector, req: ChatDraft, cancel: CancellationToken)
        -> Result<RoutedStream, CoastError>;   // RoutedStream carries the ModelRef that served it
    async fn models(&self) -> Result<Vec<ModelInfo>, CoastError>;
}
```

- Phase 1: `DirectClient` resolves the selector (exact ref or alias) to one provider and applies
  a small retry policy for retryable errors before the first token.
- Phase 2: `RouterClient` implements the same trait; `ModelSelector::Auto` and policies appear.
- Phase 3: `GatewayClient` implements it over HTTP to a Coast gateway.

Because the served model comes back with the stream, the UI already shows "answered by X", which
the router will need.

### 3.5 CLI internals (`coast-cli`)

- **Commands:** `clap` (derive).
- **Interactive input:** `reedline` (multi-line, history, key bindings). A full-screen TUI is not
  needed for chat and is out of scope for Phase 1.
- **Rendering:** streaming Markdown renderer writing to stdout with `crossterm` styling; code
  highlighting via `syntect`. Rendering is a pure function from text to styled lines so it is
  unit-testable.
- **Sessions:** a conversation is a JSON file under the data directory
  (`~/.local/share/coast/conversations/<id>.json`, platform equivalent via `directories`), written
  atomically after each turn, with file mode `0600`. It stores messages, the model per assistant
  turn, and usage. No database.
- **Context:** the full history is sent each turn. If it nears the model's context window, the
  CLI warns and offers `/new` or dropping the oldest turns. No automatic summarization in Phase 1.
- **Config:** `~/.config/coast/config.toml`, `$COAST_CONFIG` override, validated with all issues
  reported together.

```toml
default_model = "anthropic/claude-sonnet-5-5"

[aliases]
fast  = "openai/gpt-5.2-mini"
smart = "anthropic/claude-opus-5-5"

[providers.anthropic]
kind = "anthropic"

[providers.openrouter]
kind = "openai_compatible"
base_url = "https://openrouter.ai/api/v1"

[providers.local]
kind = "openai_compatible"
base_url = "http://localhost:11434/v1"
auth = "none"
```

(Model names above are examples; the real defaults are chosen from each provider's live model
list when the config is created.)

### 3.6 Credentials and security

- Keys are stored in the OS keychain (`keyring` crate: macOS Keychain, Windows Credential
  Manager, Secret Service on Linux). `coast auth add` reads the key with hidden input; keys are
  never accepted as command-line arguments (they would land in shell history).
- Environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, or
  `api_key_env` per provider) override the keychain, for CI and scripts.
- If no keychain is available (headless Linux), Coast says so and uses environment variables. No
  plaintext key file in Phase 1.
- Keys are wrapped in a `Secret` type whose `Debug`/`Display` print `***`; HTTP logging redacts
  auth headers. A test asserts no key reaches logs, conversation files, or error messages.
- HTTPS only (rustls) except for explicitly configured `localhost` base URLs.
- Conversations are private files (`0600`); `coast history rm` deletes them.

### 3.7 Errors and rate limits

- Retryable classes are retried up to 3 times with exponential backoff and jitter, honouring
  `retry-after`, **only before the first token**. The user sees a quiet "rate limited, retrying in
  4s…" line.
- After the first token, a failure keeps the partial answer, marks it incomplete, and offers to
  retry.
- Every error message says what happened, which provider, and what to do (`coast auth add
  openai`, check the base URL, choose a model with a bigger context window).
- Timeouts: connect 10s, first token 60s, idle between chunks 60s; configurable.

## 4. Dependencies

`tokio`, `reqwest` (rustls, streaming), `serde`/`serde_json`, `toml`, `clap`, `reedline`,
`crossterm`, `syntect`, `pulldown-cmark`, `keyring`, `directories`, `thiserror`, `async-trait`,
`futures`, `tokio-util` (cancellation), `tracing`. Tests: `wiremock`, `insta`, `tempfile`.

Toolchain: stable Rust, 2024 edition, `#![forbid(unsafe_code)]`, `cargo fmt`, `clippy -D warnings`,
`cargo test` in CI (GitHub Actions) on macOS and Linux.

## 5. Milestones

Each ends with passing tests and a pause for review.

| #   | Milestone                     | Delivers                                                                                                                   | Done when                                                                     |
| --- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| C0  | Foundation                    | Workspace, `coast-core` types and errors, config load/validate, `coast config path/check`, CI                              | fmt, clippy, tests green; config errors are reported with paths               |
| C1  | First provider, one-shot chat | Anthropic adapter, `DirectClient`, `coast chat "…"` streaming, stdin input, env-var keys                                   | Fixture tests for translation, streaming, errors; live test passes with a key |
| C2  | More providers, models        | OpenAI, OpenAI-compatible (+ Ollama preset), Gemini; `coast models`; metadata table                                        | Same fixture suite per adapter; one conversation works on all four            |
| C3  | Credentials                   | Keychain storage, `coast auth add/list/remove`, `Secret` type, redaction tests                                             | No key appears in any file, log, or error in tests                            |
| C4  | Interactive chat              | REPL, Markdown streaming render, slash commands, cancellation, usage line, conversations, `--continue/--resume`, `history` | Daily use for a week without friction issues                                  |
| C5  | Hardening and release         | Retries and rate-limit UX, timeouts, error copy, docs, install (prebuilt binaries + Homebrew tap)                          | Install from scratch to first answer in under 2 minutes                       |

C1 is the first point where `coast` is useful. C4 is where it becomes a daily tool.

## 6. Decisions to record (need approval)

1. **Rust for the CLI.** Reason: adapters are reused by the router and gateway, and the CLI hosts
   the local runtime later. This reverses the TypeScript choice made for the earlier prototype
   (`~/Claude Code/coast`, decision D16). That prototype's design (canonical model, error classes,
   router pipeline) carries over; its code does not.
2. **Line-based REPL, not a full-screen TUI**, for Phase 1.
3. **JSON files for conversations**, no database.
4. **Keychain + env vars only**, no plaintext key file.
5. **Direct HTTP adapters**, no vendor SDKs.

## 7. Risks and open questions

- **Provider API drift.** Streaming formats change. Mitigation: recorded fixtures, live tests on a
  schedule, adapter-local quirk flags.
- **Keychain on Linux and in containers** can be missing or prompt unexpectedly. Mitigation: env
  var path is first-class and documented.
- **Model metadata goes stale** (prices, context windows). Mitigation: bundled table plus provider
  model lists; unknown is shown as unknown. A live catalog is Phase 2/3 work.
- **Streaming Markdown rendering** is fiddly (unclosed code fences mid-stream). Mitigation: render
  committed lines, re-render the in-progress block; snapshot tests.
- **Scope creep** into tools, images, or agents. They are out of scope: images and file attachments
  may come at the end of Phase 1 only if C0–C5 are done.

Open questions:

1. Rust for the CLI (decision 1): confirm?
2. License: Apache-2.0, MIT/Apache dual, or closed for now?
3. Telemetry: none by default, assumed. Confirm.
4. Which providers beyond the four must work at C2 (for example a specific local server)?
5. What happens to `~/Claude Code/coast`: archive as reference, or keep developing in parallel?
