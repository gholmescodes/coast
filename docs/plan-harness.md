# Next build: Supabase, the harness, and agent swarms

Status: planned, not started. Written 2026-12-20 after commit 2a2259a.

The work comes in three parts, built in this order, and each part gets pushed as it lands:

1. Supabase becomes the database.
2. The harness: tool calling, tools and the agent loop.
3. Agent swarms and orchestration, the biggest part.

## Where the code is today

- **Messages are text only.** `ContentPart` in `src/core/types.ts` is only `{type:"text"}`. `StreamEvent` has no tool events. No adapter sends or reads tool calls, so the harness can't work until that changes (step 2.1).
- **The gateway store is synchronous SQLite.** `src/gateway/store.ts` uses `node:sqlite`. `server.ts` and `limits.ts` call `verifyKey` and `tokensSince` synchronously. Moving to Supabase means making the store async.
- **No Supabase tooling on this machine.** The Supabase CLI and Docker aren't installed, so the schema ships as SQL migrations. You link the project and push them yourself.

---

## 1. Supabase as the database

### 1.1 Schema
Ships as `supabase/migrations/0001_coast.sql`.

| Table | Purpose | Notes |
|---|---|---|
| `profiles` | one row per user (`id` = `auth.users.id`), email, name, plan, status | plan is checked against the plans in `plans.ts` |
| `api_keys` | id, user_id, sha256 hash (`bytea`), last4, name, scopes, expires_at, revoked_at, last_used_at | never stores the secret |
| `usage_events` | the same columns as today's `usage` table | no prompt or answer text, ever |
| `conversations` | id, user_id, title, model, created/updated, `deleted_at` | only written when cloud sync is on |
| `messages` | id, conversation_id, role, content (`jsonb` parts, including tool calls), usage, model, created_at | |
| `agent_runs` / `agent_steps` | swarm runs and their steps: status, cost, timing | stores outcomes, and only stores content when sync is on |

- **Row-level security on every table.** Users can read their own rows. Only the gateway, using the service role key, writes `api_keys`, `usage_events` and `profiles.plan`.
- **Indexes:** `usage_events(user_id, created_at)`, `messages(conversation_id, created_at)` and `api_keys(id)`.
- **SQL function `usage_tokens_since(user_id, since)`** for the daily quota, plus a view `usage_daily` for `/v1/usage`.

### 1.2 Store interface
- **`Store` interface** in `src/gateway/store.ts`, with every method async: `verifyKey`, `recordUsage`, `tokensSince`, `usageSummary`, users, keys, conversations, messages.
- **`SupabaseStore`** in `src/gateway/supabase-store.ts`:
  - uses `@supabase/supabase-js` and reads `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the environment, never from config files or chat;
  - batches `recordUsage` writes (every 1s or 100 rows) so a request never waits on them, and flushes on shutdown;
  - caches verified keys in memory for 30s, and revoking a key clears the cache.
- **`SqliteStore`:** today's code, kept for `--dev` and offline tests behind the same interface.
- **Gateway changes:**
  - `server.ts` awaits auth.
  - `RateLimiter` loads each user's daily total asynchronously the first time it sees them; its buckets stay in memory.
  - Later, when there is more than one gateway: move the buckets to Redis or a Postgres function.
- **`coast serve`:** `--store supabase|sqlite`. Supabase is the default when `SUPABASE_URL` is set.

### 1.3 Chat cloud sync (opt-in per client)
- **Config:** a new `[sync]` section with `enabled = false`, the gateway URL, and the key name taken from env. The default is off.
- **Gateway endpoints** (new key scope `sync`):
  - `POST /v1/conversations`, `GET /v1/conversations`, `GET /v1/conversations/:id`, `DELETE /v1/conversations/:id`;
  - `POST /v1/conversations/:id/messages`, which accepts several messages at once and is idempotent by client message id.
- **CLI:** `coast chat` and the TUI save chats locally (`~/.local/share/coast/chats/*.jsonl`) and push new turns in the background when sync is on. `coast sync status|push|pull|off` manages it.
- **Turning sync off** stops uploads, and `coast sync purge` deletes the user's cloud copies.
- **Usage is always recorded server-side; chats only when sync is on.**

---

## 2. The harness

### 2.1 Tool calling in the core and in every adapter
- **Types:**
  - `ContentPart` gains `{type:"tool_call", id, name, input}` and `{type:"tool_result", id, content, isError}`.
  - `ChatRequest` gains `tools: ToolSpec[]` (name, description, JSON Schema) and `toolChoice: "auto"|"none"`.
- **Stream events:** `tool_call_start`, `tool_call_delta` (partial JSON), `tool_call` (complete, with the parsed input).
- **Adapters:**
  - **Anthropic:** `tools` with `eager_input_streaming: true`, `tool_use` and `tool_result` blocks. No forced `tool_choice`, since it returns a 400 on Opus 5.5 and Sonnet 5.5.
  - **OpenAI Responses:** `function_call` and `function_call_output` items.
  - **Chat Completions:** `tool_calls` arrive as deltas and are assembled per index.
  - **Gemini:** `functionDeclarations`, `functionCall` and `functionResponse`.
- **Router:** add a `toolUse` strength to the catalog. Requests with tools only go to models that support tools.
- **Gateway:** `/v1/chat` and `/v1/chat/completions` accept `tools` (the reason it's on today's unsupported list goes away), under per-plan limits on tool count and schema size.

### 2.2 Tools (`src/harness/tools/`)
Each tool has a zod input schema, a description, a risk level and `run(input, ctx)`.

- **Read-only:** `read_file` (line ranges), `list_dir`, `glob`, `grep`.
- **Write:** `write_file`, `edit_file` (exact string replace, must be unique), `apply_patch`.
- **Execute:** `bash`, with a timeout, an output cap and a kill on abort. Long-running commands run in the background with `bash_output`.
- **Web:** `web_fetch` (http/https only, size cap, HTML converted to text).
- **Agents:** `spawn_agent`, `send_message` and `wait_for` (used by the swarm, section 3).
- **MCP:** connect configured MCP servers and expose their tools under the names `mcp__server__tool`.
- **Limits on every tool:**
  - file paths stay inside the workspace root, with symlinks resolved first;
  - results are truncated with a note saying so;
  - tool output is treated as data and never followed as instructions.

### 2.3 Permissions
- **Modes:** `ask` (the default; confirm every write or exec), `auto-edit` (file edits allowed, commands still need a yes), `plan` (read-only) and `trusted` (everything inside the workspace).
- **Rules in config:** `[harness.permissions] allow = ["bash:pnpm test*"]`, `deny = ["bash:rm -rf*", "web_fetch:*internal*"]`. Deny always wins.
- **Always confirmed in every mode:** commands that are destructive or reach the network (`rm -rf`, `git push`, `curl … | sh`, writes outside the workspace), unless a rule in the config names them.
- **Audit log:** every tool call is appended to `.coast/runs/<run>.jsonl`.

### 2.4 Agent loop (`src/harness/agent.ts`)
1. Build the request: system prompt plus tools plus history.
2. Stream it, and show text and tool calls as they arrive.
3. Check each tool input against its schema. Invalid or cut-off input becomes an error `tool_result` instead of a crash.
4. Check permissions, then run the tools. Read-only calls run in parallel; writes run in order.
5. Append the tool results and loop until the model stops without a tool call.

- **Budgets:** maximum turns, tokens, cost (USD) and wall time. Hitting one stops the run cleanly with a summary.
- **Context:** count tokens per turn. Near the model's limit, summarise older turns, keeping the task, the files touched and the decisions made.
- **Model choice:** every step can use `auto`, so the router picks per step (cheap models for searching, stronger ones for hard edits). Fallbacks only happen before output starts, as they do today.
- **Events:** the loop emits typed events (`step`, `tool_call`, `tool_result`, `permission_request`, `usage`, `done`) that the CLI, the TUI and the gateway can all render.
- **CLI:**
  - `coast agent "task"` runs in the current folder, with `--mode` and `--budget`.
  - `coast agent --resume <run>` resumes a run.

---

## 3. Agent swarms and orchestration (the biggest part)

### 3.1 Building blocks (`src/swarm/`)
- **`AgentSpec`:** name, role prompt, tools allowed, model or policy, budget, and whether it may spawn others.
- **`Orchestrator`:** runs a graph of agents with a concurrency limit, shared cancellation and one shared budget across the run.
- **`Blackboard`:** shared state for a run (notes, files claimed, results), so agents don't clash on the same file.
- **`Mailbox`:** messages between agents (`send_message`, `wait_for`).

### 3.2 Patterns
- **Supervisor:** a lead agent plans, then spawns workers with `spawn_agent` and combines their results. This is the default for `coast swarm`.
- **Fan-out / map-reduce:** split the work into N independent pieces (files, questions), run them in parallel, then merge.
- **Pipeline:** fixed stages, for example plan → implement → test → review. Each stage's output feeds the next.
- **Debate / verify:** two agents answer independently, then a judge picks or merges the answers. Used for risky edits.

### 3.3 Running a swarm safely
- **File ownership:** workers editing files each work in their own git worktree, or claim files on the blackboard. The orchestrator merges results and flags conflicts.
- **Limits:** a global limit on agents running at once, limits per provider (fed by the gateway's rate limits), and a cost cap for the whole run.
- **Failures:** a failing worker is retried once on a fallback model, then reported. The run never hangs on a dead worker.
- **Permission prompts:** prompts from every worker go to one queue in the CLI or TUI, so you approve them in one place.
- **Saved runs:** each run's graph, steps and usage are stored, in `agent_runs` and `agent_steps` in Supabase when sync is on and as a local JSONL file otherwise. `coast runs list|show|resume`.

### 3.4 CLI and API
- **`coast swarm "task"`:** has `--pattern supervisor|fanout|pipeline`, `--workers N` and `--budget $`, and shows a live tree of agents in the TUI.
- **Agent definitions:** live in `.coast/agents/*.toml` (role, tools, model) so teams can share them.
- **Gateway (later):** `POST /v1/runs` starts a hosted swarm and streams its events over SSE. It is billed through the same usage and plan limits, and Phase 4 (Runtime) runs it on Coast's servers.

---

## Order of work and commits
1. Supabase migration, the async `Store`, `SupabaseStore` and the gateway switched to async. Commit and push.
2. Sync endpoints, local chat history and `coast sync`. Commit and push.
3. Tool calling in the types and all four adapters, with fake-server tests per adapter. Commit and push.
4. Tools, permissions, the agent loop and `coast agent`. Commit and push.
5. Orchestrator, blackboard, mailbox, the four patterns and `coast swarm`. Commit and push.
6. Gateway `tools` support and `/v1/runs` (hosted). Commit and push.

Tests use fake clients and fake servers only; no real provider calls until you say so.

## What you need to do
- **Create the Supabase project.** I can't make accounts.
- **Apply the schema:** install the Supabase CLI, then run `supabase link` and `supabase db push`.
- **Set the secrets yourself:** put `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in your shell or secret manager. Never paste them into chat.

## Open questions
- **Supabase Auth for end users?** Should end users sign in with Supabase Auth (GitHub or email) so the site and CLI can log in, or does the gateway only issue API keys?
- **Where the harness runs:** locally only for now, or hosted swarms (`/v1/runs`) in the first version?
