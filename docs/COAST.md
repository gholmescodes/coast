# COAST

**The operating layer for AI**

> Any model. Any harness. Any tool. One unified operating layer.

Last updated: 2026-12-20. This revision replaces the original roadmap (Gateway → Runtime → Studio
→ Enterprise → Intelligence) with a build order that starts from a CLI. See the change log at the
end.

---

## 0. Now vs. eventually

Coast is a large platform. We build it one usable piece at a time. Everything in this document is
tagged with one of three states:

| Tag       | Meaning                                                                      |
| --------- | ---------------------------------------------------------------------------- |
| **NOW**   | Phase 1. Being designed and built. Only this is in scope for implementation. |
| **NEXT**  | Phase 2. Phase 1 must leave a clean path to it, but we do not build it yet.  |
| **LATER** | Phases 3–5 and beyond. Long-term direction. Shapes interfaces, not code.     |

| Phase | Product                          | State    | One-line goal                                                       |
| ----- | -------------------------------- | -------- | ------------------------------------------------------------------- |
| 1     | **Coast CLI**                    | **NOW**  | Chat with any model from the terminal.                              |
| 2     | **Coast Router**                 | **NEXT** | Pick the best model for each request, with fallbacks.               |
| 3     | **Coast Gateway**                | LATER    | One API, keys, projects, usage, budgets, around the router.         |
| 4     | **Coast Harness**                | LATER    | Model-agnostic agents: tools, state, multi-step workflows.          |
| 5     | **Coast Runtime**                | LATER    | Secure local and hosted execution: browser, computer, shell, files. |
| —     | Studio, Enterprise, Coast models | LATER    | Product surfaces and models built on top of phases 1–5.             |

**The immediate objective:** build Coast CLI and chat with any model. Then build the router that
makes accessing and using those models significantly better.

---

## 1. Vision

Coast is the operating layer for AI.

AI is developing rapidly, but its infrastructure is fragmented. Models, providers, agent harnesses,
tools, execution environments, and enterprise controls all exist separately. Developers have to
integrate different providers, manage API keys, build agent infrastructure, handle execution, and
solve reliability and security problems themselves.

Coast brings these pieces together into one platform that makes AI models and agents more
capable, reliable, secure, and accessible.

Coast is **not** another model API wrapper. It is foundational infrastructure that developers and
organizations use to access, operate, manage, and improve AI. It should not depend on a single
model provider, cloud provider, or agent framework.

Coast brings together six systems:

| System             | What it is                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Models**         | External frontier models, open-source models, proprietary Coast models, fine-tuned models, and custom models built for individual organizations. |
| **Gateway**        | One unified API for accessing and interacting with models across providers.                                                                      |
| **Router**         | Intelligent model selection by task requirements, quality, cost, speed, availability, and reliability.                                           |
| **Harness**        | Agent execution and orchestration across models, harnesses, tools, and workflows.                                                                |
| **Runtime**        | Secure execution of agents and tools: browser automation, computer use, filesystem, terminal, and APIs.                                          |
| **Infrastructure** | Reliability, security, observability, authentication, usage, billing, and deployment.                                                            |

---

## 2. Platform architecture

### 2.1 Target architecture (LATER: what Coast becomes)

```
            Surfaces:  CLI · SDKs (TS, Python) · Unified API · Web dashboard · Studio
                                          │
 ┌────────────────────────────────────────▼─────────────────────────────────────────┐
 │                                   CONTROL PLANE                                  │
 │  auth · orgs · projects · API keys · permissions · routing policies · billing    │
 │  usage · observability · governance · model catalog                              │
 └────────────────────────────────────────┬─────────────────────────────────────────┘
                                          │ config, policy, credentials
 ┌────────────────────────────────────────▼─────────────────────────────────────────┐
 │                                  EXECUTION PLANE                                 │
 │                                                                                  │
 │   ┌──────────┐   ┌──────────┐   ┌───────────────┐   ┌─────────────────────────┐  │
 │   │ Harness  │──►│ Gateway  │──►│    Router     │──►│ Provider adapters       │──┼─► Models
 │   │ agents,  │   │ ingress, │   │ classify,     │   │ Anthropic, OpenAI,      │  │   (external,
 │   │ tools,   │   │ auth,    │   │ filter, score,│   │ Google, open-source,    │  │    open, Coast,
 │   │ state    │   │ limits,  │   │ plan, retry,  │   │ local, Coast models     │  │    custom)
 │   └────┬─────┘   │ logging  │   │ fallback      │   └─────────────────────────┘  │
 │        │         └──────────┘   └───────────────┘                                │
 │   ┌────▼─────────────────────────────────────────┐                               │
 │   │ Runtime: browser · computer · shell · files  │  local (via CLI) or hosted    │
 │   │ sandboxing · permissions · sessions          │                               │
 │   └──────────────────────────────────────────────┘                               │
 └──────────────────────────────────────────────────────────────────────────────────┘
```

Each box is a separate system with a clear interface. The harness reaches models only through the
gateway and router, never through a provider directly.

### 2.2 Phase 1 architecture (NOW: what we build first)

```
 ┌───────────────────────────── coast (one binary) ─────────────────────────────┐
 │                                                                              │
 │  CLI layer         commands · interactive chat · rendering · slash commands  │
 │       │                                                                      │
 │  Session layer     conversations · context · persistence · usage totals      │
 │       │                                                                      │
 │  ModelClient  ◄─── the seam. Phase 1: Direct (selector → one provider)       │
 │       │            Phase 2: Router.  Phase 3: Gateway client.                │
 │       │                                                                      │
 │  Provider adapters (shared library)                                          │
 │    anthropic · openai · openai-compatible · gemini                           │
 │       │                                                                      │
 │  Core types        canonical request/response, stream events, error classes  │
 │  Credentials       OS keychain + environment variables                       │
 └───────┬──────────────────────────────────────────────────────────────────────┘
         ▼
   Provider APIs (HTTPS, streaming)
```

What is deliberately absent in Phase 1: no server, no database, no Coast accounts, no routing, no
agents, no tool execution. See `docs/plans/phase-1-cli.md` for the full plan.

### 2.3 System descriptions

#### Models (LATER, except external providers which start NOW)

- External frontier models (Anthropic, OpenAI, Google, and others). **NOW**, through the CLI.
- Open-source models, hosted or local (Ollama, vLLM, LM Studio, llama.cpp servers).
- Proprietary Coast models.
- Fine-tuned models and custom models built for individual organizations, deployable internally
  or as a service.

#### Gateway (Phase 3)

A unified API for accessing AI models, built around the router.

- Unified API compatible with multiple provider wire formats (OpenAI Chat Completions first;
  Anthropic Messages and OpenAI Responses so harnesses such as Claude Code and Codex work).
- API key and project management.
- Provider integrations and a model catalog with discovery.
- Streaming.
- Usage tracking, cost monitoring, and request logging.
- Rate limits, quotas, budgets, and cost controls.
- Authentication and permissions.
- Reliability and fallback (delegated to the router).

Developers should be able to integrate Coast without rewriting their applications for every
provider, and switch models without rebuilding them.

#### Router (Phase 2)

Selects the best model for each request. Routing is a pipeline, not a preference list, and each
stage is replaceable:

1. **Classify** the task (`chat`, `code`, `reasoning`, `extraction`, `vision`, …): explicit hint
   first, then a cheap heuristic.
2. **Candidates:** every (model, provider) pair that could serve the request.
3. **Filter** on hard constraints: capabilities, context window, user policy, budget, provider
   health.
4. **Score** on soft objectives: quality, cost, latency, weighted by policy.
5. **Plan** an ordered list of attempts, with the reason for each. Plans are visible, so "why
   did this go there?" always has an answer.
6. **Execute** with retry budgets, timeouts, backoff honouring `retry-after`, automatic fallback,
   and circuit breakers.

Also: user-defined routing preferences and policies, prompt-cache affinity (a conversation sticks
to the provider holding its cache), model evaluation and performance tracking feeding the quality
scores. The router is reachable from the CLI (`--model auto`) and later through the gateway API.

This absorbs most of what the original document called **Coast Intelligence**: routing, cost,
latency and reliability optimization, provider comparisons, and evaluation-driven model selection
are the router's long-term learning layer.

#### Harness (Phase 4)

Agent execution and orchestration: agents that reason, use tools, keep state, call models, and
run multi-step workflows.

- Model-agnostic: every model call goes through the router.
- Typed tools, MCP client support, parallel tool calls, limits, permission hooks.
- Sessions, checkpoints and resume, traces and replay.
- Support for different agent harnesses and execution strategies rather than locking developers
  into one.

#### Runtime (Phase 5)

Secure execution of agents and tools, locally and hosted.

- Browser automation, computer interaction, filesystem operations, terminal execution, tool and
  API execution.
- Persistent sessions, context and state.
- Sandboxing, permissions and approvals, execution monitoring.
- Secure communication with Coast.

The **local runtime is controlled through the user-installed Coast CLI**. That is a deliberate
reason the Phase 1 CLI is a real product and not a throwaway: it becomes the host process for the
local runtime. The local runtime is reusable infrastructure that other applications built on Coast
can use too.

#### Infrastructure (cross-cutting, grows with each phase)

Reliability, security, observability, authentication, usage, billing, and deployment. In Phase 1
this means only: secure credential storage, classified errors, retries, and local usage display.

#### Product surfaces built on the platform (LATER)

These were top-level products in the original document. They remain part of the vision, built on
top of the five systems above rather than alongside them.

- **Coast Studio:** model playground, agent creation and configuration, prompt management, custom
  model development, fine-tuning, dataset management, evaluation, testing and benchmarking,
  workflow development, deployment management.
- **Coast Enterprise:** organizations and teams, SSO, role-based access control, centralized model
  access, governance and policies, model permissions, usage limits, budgets, audit logs, security
  controls, private deployments, internal and customer-facing AI systems, custom models on
  internal company data.

---

## 3. Unified infrastructure

All Coast systems work together. A developer should be able to start with the CLI, call the
gateway, use the runtime, build agents through the harness, and manage everything through the
same platform.

The infrastructure should support external providers, open-source models, private models, custom
models, different agent harnesses, different tool providers, local execution, hosted execution,
and enterprise deployments.

Adoption is incremental: get started in minutes, connect a model, make a request, and gradually
adopt more of Coast.

---

## 4. Architecture principles

- **Provider independence.** Support multiple model providers; adding one is a new adapter, never
  a change to the CLI, router, or gateway.
- **Modularity.** Gateway, router, harness, runtime, and governance are separate systems with clear
  interfaces.
- **Security first.** Security, permissions, isolation, authentication, and auditing are
  foundational, from Phase 1 on.
- **Reliability.** Provider failures, execution failures, rate limits, and network issues are
  handled deliberately, never by crashing or silently dropping data.
- **Developer experience.** Excellent CLI, APIs, SDKs, documentation, and dashboards.
- **Performance.** Efficient and designed for high-throughput workloads where it matters.
- **Interoperability.** Developers keep their existing models, tools, harnesses, and workflows.
- **Build what the current phase needs.** Design interfaces for the future; implement only the
  present. No infrastructure before it has a user.

---

## 5. Core technical decisions (carried forward)

These decisions came out of the earlier Coast design work (December 2026) and still hold. They
apply from Phase 1.

1. **Canonical model in the middle (M + N, not M × N).** Every surface (CLI, later API ingress)
   and every provider adapter translates to and from one canonical request, response, and
   stream-event model. A new provider or a new wire protocol is one module.
2. **Never drop silently.** If a request uses a feature the chosen provider cannot express, the
   adapter returns an `unsupported` error rather than quietly ignoring it. The router later treats
   that candidate as ineligible.
3. **Namespaced extensions.** Provider-specific options pass through under the provider's name, so
   Coast never blocks a feature because the canonical model has not caught up.
4. **Errors carry a class**, because retry and fallback depend on it:
   - retryable: `rate_limited`, `unavailable`, `timeout`, `connection`;
   - fallback-eligible: `auth`, `unsupported`, `context_too_long`;
   - terminal: `invalid_request`, `content_filtered`.
5. **Streaming fallback only before the first token.** Switching models mid-answer produces
   incoherent output; after the first token, a failure ends the stream with an error.
6. **Direct HTTP adapters, not vendor SDKs.** Exact control over translation (thinking blocks, cache
   control, tool-call deltas) and error mapping. Each adapter is kept honest by recorded-fixture
   tests, with opt-in live tests when a key is present.
7. **One adapter per protocol family, not per model.** OpenAI Chat Completions also reaches xAI,
   DeepSeek, Mistral, Groq, Together, Fireworks, OpenRouter, Ollama, vLLM and others;
   per-provider differences are quirk flags, not new adapters.
8. **Secrets never land in plain files, logs, or databases.** Provider keys come from the OS
   keychain or from environment variables. Future Coast API keys are stored only as hashes.
9. **Config at `~/.config/coast/config.toml`** on every OS (`$COAST_CONFIG` overrides). Config is
   validated with every problem reported at once, with its path; unknown keys are errors.
10. **Capabilities are known or marked unknown, never guessed.** Model metadata comes from the
    provider's model list merged with a maintained table of prices, context windows, and
    capabilities.

---

## 6. Technical direction

Use the technology appropriate to each component, and avoid unnecessary infrastructure.

| Area                                                                        | Choice                                              | When  |
| --------------------------------------------------------------------------- | --------------------------------------------------- | ----- |
| Everything: CLI, provider adapters, router, gateway, harness, runtime, SDKs | **TypeScript** on Node 22+ (strict)                 | NOW   |
| CLI tooling                                                                 | pnpm, commander, zod, smol-toml, Biome, vitest      | NOW   |
| Web application                                                             | Next.js, Tailwind CSS, Base UI                      | LATER |
| Early application data and auth                                             | Supabase (PostgreSQL + auth)                        | LATER |
| Gateway storage at scale                                                    | PostgreSQL                                          | LATER |
| Browser automation                                                          | Playwright                                          | LATER |
| Frontend deployment                                                         | Vercel                                              | LATER |
| First model integrations                                                    | Anthropic, OpenAI, Google Gemini, OpenAI-compatible | NOW   |

Coast is TypeScript only. One language means the provider adapters written for the CLI become the
router's and gateway's adapters without a rewrite, and it matches the ecosystem of most harnesses
and SDKs. Components can move to dedicated infrastructure as Coast grows.

---

## 7. Control plane and execution plane

Coast separates management from execution.

**Control plane:** authentication, organizations, projects, API keys, permissions, model
configuration, routing policies, agent configuration, billing, usage, observability, governance.

**Execution plane:** model requests, routing, agent execution, tool execution, browser automation,
computer use, terminal and filesystem operations, sandboxing, session management.

This separation lets Coast support local, hosted, and enterprise execution. In Phase 1 the
"control plane" is just a local config file and the OS keychain; the execution plane is the CLI
process calling providers directly.

---

## 8. Developer experience

Coast is reached through the CLI, SDKs, the unified API, the web dashboard, and agent development
tools. The **CLI is the first surface** and stays a first-class one: it is how developers chat
with models, how they will use the router, and how they will run the local runtime.

The experience stays simple even when the infrastructure underneath is sophisticated.

---

## 9. Roadmap

Each phase ends with something we use ourselves, tested, documented, and reviewed before the next
phase starts.

### Phase 1: Coast CLI (NOW)

A polished command-line interface for chatting with any model from the terminal. A genuinely
useful product, not a prototype.

- Connect multiple providers: Anthropic, OpenAI, Google, and any OpenAI-compatible endpoint
  (which covers many others, including local servers).
- Configure and securely store provider API keys.
- Select a provider and model; list available models with their metadata.
- Stream responses.
- Maintain conversation context; start new conversations and continue existing ones.
- Show model information and token usage (and estimated cost where known).
- Handle provider errors and rate limits properly.
- A clean, responsive terminal interface, both interactive and scriptable (pipes, one-shot).
- A foundation that plugs into the router and gateway later without rewriting the CLI.

Not hardcoded around any provider or model: a modular provider architecture with one internal
interface. Direct provider integrations; no gateway.

**Done when:** we use `coast` daily against at least three providers; adapters pass fixture tests;
keys never appear in files or logs; rate limits and outages produce clear messages and sensible
retries.

### Phase 2: Coast Router (NEXT)

Starts once the CLI works reliably across multiple providers. Implements the pipeline in §2.3:
task classification, capabilities, quality requirements, cost, latency, availability, automatic
fallbacks, retry policies, user-defined preferences, and evaluation and performance tracking.

Reachable first from the CLI (`coast chat --model auto`, routing policies in config, route
explanations in the output), then through the unified API.

**Done when:** a failing provider is routed around without the user noticing; vision and tool
requests only reach capable models; every routing decision can be explained.

### Phase 3: Coast Gateway (LATER)

The unified API around the router: provider-compatible endpoints, API keys and projects, model
catalog, streaming, usage tracking, request logging, rate limits and quotas, budgets and cost
controls, authentication and permissions, reliability and fallback. The CLI gains the option to
talk to a Coast gateway instead of providers directly.

**Done when:** an application using an official provider SDK works through Coast by changing only
its base URL and key.

### Phase 4: Coast Harness (LATER)

Agent harness and orchestration: reasoning, tools, state, model calls through the router,
multi-step workflows. Model-agnostic, supporting different harnesses and execution strategies.

**Done when:** a multi-step task with tools runs on any routed model, and can be resumed.

### Phase 5: Coast Runtime (LATER)

Local and hosted execution: browser automation, computer interaction, filesystem, terminal, tools,
persistent sessions, permissions and approvals, secure communication with Coast. The local runtime
runs under the user-installed CLI and is reusable by other applications built on Coast.

**Done when:** an agent completes a browser task on the user's machine with every action gated by
the user's permissions.

### Beyond Phase 5

Studio, Enterprise, and Coast's own and custom models (§2.3). They are long-term product areas,
not requirements for any current phase.

---

## 10. How we build

For every major feature:

1. Explain the feature and its purpose.
2. Write a detailed Markdown implementation plan (in `docs/plans/`).
3. Explain the architecture and the technical decisions.
4. Identify dependencies and potential problems.
5. Wait for approval before implementing.
6. Implement and test.
7. Update the documentation to reflect what was actually built.

Prioritize architecture, developer experience, reliability, and security. Do not implement future
phases early because they are part of the vision.

---

## 11. Design direction

Coast should feel like a premium developer infrastructure platform, combining Vercel's technical
precision, Linear's simplicity, Stripe's developer experience, and Databricks' infrastructure
depth.

Visual direction: powder blue and icy blue, soft white backgrounds, deep navy typography, Geist
Sans and Geist Mono, spacious layouts, minimal clutter, strong information hierarchy, clean
technical dashboards.

| Token      | Value     |
| ---------- | --------- |
| Blue       | `#287DEB` |
| Navy       | `#172D4B` |
| Background | `#F3F8FF` |
| Ice blue   | `#E8F2FF` |

Web interfaces use Base UI and Tailwind as the foundation, customized into Coast's own design
system.

**In the terminal (Phase 1):** the same restraint. Coast blue (`#287DEB`, with a 256-color
fallback) is the single accent for prompts, model names, and highlights; everything else uses the
terminal's own foreground and dim tones so it reads well on light and dark themes. Respect
`NO_COLOR` and non-TTY output. Calm, sparse output with a clear hierarchy: the answer first,
metadata (model, tokens, cost, latency) quiet underneath.

---

## 12. Business direction

Coast serves individual developers, startups, and large organizations.

Potential revenue streams: model API usage, gateway subscriptions, routing and optimization,
agent execution, hosted runtime usage, enterprise subscriptions, private deployments, custom
model development, advanced governance and security.

The infrastructure is designed for usage-based pricing and sustainable margins. The CLI itself is
free and is the entry point to the platform.

---

## 13. Overall objective

Coast should become the platform developers and organizations use to build, access, operate, and
manage AI. It should not be limited to one model, one provider, one harness, or one execution
environment.

We build toward that from day one, without trying to build all of it in the first milestone:
**Coast CLI first. Chat with any model. Then the router that makes using those models
significantly better.**

---

## Change log

**2026-12-20**

- Renamed from "operating platform" to "operating layer"; vision restated around six systems:
  Models, Gateway, Router, Harness, Runtime, Infrastructure.
- New roadmap: Phase 1 CLI, Phase 2 Router, Phase 3 Gateway, Phase 4 Harness, Phase 5 Runtime.
  Replaces Gateway → Runtime → Studio → Enterprise → Intelligence.
- Router is now its own system; the former "Coast Intelligence" folds into it.
- Harness split out from Runtime as its own phase.
- Studio and Enterprise kept as later product surfaces built on the platform.
- Added "Now vs. eventually" (§0), target and Phase 1 architecture diagrams (§2.1, §2.2), and the
  carried-forward technical decisions (§5).
- Technical direction: TypeScript only (Rust dropped); Next.js, Supabase, Playwright, and Vercel moved
  to later phases.
- Added terminal design guidance to the design direction.
- Added the development process (§10).

**2026-12-19:** original document.
