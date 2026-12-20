import type { CSSProperties } from "react";
import { Brand, type BrandName } from "@/components/brand";
import { NavShell, Reveal, ScrollLit, TypedTerminal } from "@/components/client";
import { Footer } from "@/components/footer";
import { Logo } from "@/components/logo";
import { type Glyph, Tile, type Tone } from "@/components/tile";

type M = { tone: Tone; brand: BrandName; label: string };

/** Hero ring: real model-maker marks on pastel tiles, sized like Skydive's portraits. */
const MODELS: M[] = [
  { tone: "sand", brand: "claude", label: "opus-5.5" },
  { tone: "lilac", brand: "gemini", label: "gemini-3" },
  { tone: "peach", brand: "mistral", label: "mistral" },
  { tone: "sky", brand: "meta", label: "llama-4" },
  { tone: "mint", brand: "deepseek", label: "deepseek" },
  { tone: "rose", brand: "qwen", label: "qwen-3" },
  { tone: "butter", brand: "huggingface", label: "open models" },
  { tone: "sage", brand: "ollama", label: "local" },
  { tone: "sky", brand: "openrouter", label: "openrouter" },
  { tone: "sand", brand: "anthropic", label: "sonnet-5.5" },
  { tone: "lilac", brand: "perplexity", label: "sonar" },
  { tone: "mint", brand: "nvidia", label: "nemotron" },
  { tone: "peach", brand: "alibaba", label: "qwen-max" },
  { tone: "butter", brand: "x", label: "grok-4" },
  { tone: "rose", brand: "googlecloud", label: "vertex" },
  { tone: "sage", brand: "lmstudio", label: "lm studio" },
  { tone: "sand", brand: "claude", label: "haiku-5.5" },
  { tone: "lilac", brand: "google", label: "flash" },
];
const SIZES = [70, 58, 72, 60, 66, 56, 72, 58, 64, 74, 56, 68, 60, 70, 56, 66, 62, 58];

const FLOATS = [
  { i: 0, x: "13%", y: "6%", s: 74, d: "0s" },
  { i: 4, x: "46%", y: "12%", s: 44, far: true, d: "-2s" },
  { i: 3, x: "72%", y: "4%", s: 70, d: "-4s" },
  { i: 6, x: "-1%", y: "38%", s: 78, d: "-1s" },
  { i: 1, x: "88%", y: "56%", s: 84, d: "-3s" },
  { i: 8, x: "7%", y: "76%", s: 70, d: "-5s" },
  { i: 10, x: "22%", y: "64%", s: 42, far: true, d: "-6s" },
  { i: 12, x: "40%", y: "84%", s: 46, far: true, d: "-2.5s" },
  { i: 2, x: "60%", y: "74%", s: 58, d: "-7s" },
  { i: 5, x: "78%", y: "66%", s: 72, d: "-1.5s" },
  { i: 9, x: "92%", y: "16%", s: 48, far: true, d: "-3.5s" },
];

/** Providers. OpenAI, AWS and Azure have no mark in Simple Icons, so they show as text. */
const PROVIDERS: { name: string; brand?: BrandName; short?: string }[] = [
  { name: "Anthropic", brand: "anthropic" },
  { name: "OpenAI", short: "OpenAI" },
  { name: "Gemini", brand: "gemini" },
  { name: "Bedrock", short: "AWS" },
  { name: "Vertex", brand: "googlecloud" },
  { name: "Azure", short: "Azure" },
  { name: "Mistral", brand: "mistral" },
  { name: "OpenRouter", brand: "openrouter" },
  { name: "Ollama", brand: "ollama" },
  { name: "Hugging Face", brand: "huggingface" },
];

const WORKS_WITH: BrandName[] = ["anthropic", "gemini", "mistral", "meta", "ollama"];

const SYSTEMS: { tone: Tone; glyph: Glyph; label: string; phase: string }[] = [
  { tone: "sky", glyph: "wave", label: "CLI", phase: "now" },
  { tone: "lilac", glyph: "bars", label: "Router", phase: "phase 2" },
  { tone: "mint", glyph: "hex", label: "Gateway", phase: "phase 3" },
  { tone: "peach", glyph: "ring", label: "Harness", phase: "phase 4" },
  { tone: "rose", glyph: "tri", label: "Runtime", phase: "phase 5" },
  { tone: "butter", glyph: "star", label: "Models", phase: "all of them" },
];

const USE_CASES: {
  tone: Tone;
  glyph: Glyph;
  label: string;
  text: string;
  when?: string;
  runs: BrandName[];
}[] = [
  {
    tone: "sky",
    glyph: "wave",
    label: "Commit writer",
    text: "Pipe in your diff, get a clean commit message back.",
    runs: ["claude", "github"],
  },
  {
    tone: "lilac",
    glyph: "half",
    label: "Code reviewer",
    text: "Ask two models for a second opinion on the same patch.",
    runs: ["claude", "gemini", "github"],
  },
  {
    tone: "mint",
    glyph: "diamond",
    label: "Log explainer",
    text: "Stream a stack trace in and find the cause in plain words.",
    runs: ["gemini", "deepseek"],
  },
  {
    tone: "peach",
    glyph: "dot",
    label: "Local & private",
    text: "Run Llama or Qwen on Ollama with the same commands.",
    runs: ["ollama", "meta", "qwen"],
  },
  {
    tone: "rose",
    glyph: "tri",
    label: "Model shootout",
    text: "Switch models mid-conversation and compare answers.",
    runs: ["claude", "mistral", "x"],
  },
  {
    tone: "butter",
    glyph: "bars",
    label: "Cost router",
    text: "Send each request to the cheapest model that can do it.",
    when: "soon",
    runs: ["openrouter", "gemini"],
  },
  {
    tone: "sage",
    glyph: "hex",
    label: "Team gateway",
    text: "Shared keys, budgets and audit logs for every team.",
    when: "soon",
    runs: ["anthropic", "googlecloud"],
  },
  {
    tone: "sand",
    glyph: "ring",
    label: "Agent runtime",
    text: "Run long agent jobs locally, controlled from the CLI.",
    when: "later",
    runs: ["claude", "huggingface"],
  },
];

/** Hark-style prompt slides: things people ask Coast to do. */
const PROMPTS: { text: string; m: number }[] = [
  { text: "Review this pull request with Opus and Gemini and tell me where they disagree.", m: 0 },
  { text: "Write a commit message for everything I staged, in our team's style.", m: 9 },
  { text: "Explain this stack trace like I joined the project yesterday.", m: 1 },
  { text: "Summarise these meeting notes without sending them off my laptop.", m: 7 },
  { text: "Translate the README into German and Japanese.", m: 2 },
  { text: "Find the cheapest model that still passes our eval set.", m: 8 },
  { text: "Turn this CSV into a chart spec and a short write-up.", m: 4 },
  { text: "Draft release notes from the last 40 commits.", m: 13 },
];

/*
 * The "Coming soon to" row uses these companies' real marks. Showing them implies a
 * relationship: get each company's written OK before this goes live.
 */
const COMPANIES: { name: string; brand: BrandName }[] = [
  { name: "Lufthansa", brand: "lufthansa" },
  { name: "Deutsche Bank", brand: "deutschebank" },
  { name: "Vercel", brand: "vercel" },
  { name: "Google", brand: "google" },
  { name: "Anthropic", brand: "anthropic" },
];

const PIPE_SCRIPT = [
  { kind: "cmd" as const, text: 'git diff | coast "write a commit message"' },
  { kind: "out" as const, text: "Add OpenAI and Gemini providers behind one request format" },
  { kind: "d" as const, text: "anthropic/claude-opus-5-5 · 812 in / 14 out · 1.2s" },
  { kind: "cmd" as const, text: 'coast -m ollama/llama3 "summarise" < README.md' },
  { kind: "out" as const, text: "Coast is a CLI for chatting with any AI model…" },
  { kind: "d" as const, text: "ollama/llama3 · local · 0.8s" },
  { kind: "cmd" as const, text: "coast models -p google" },
  { kind: "g" as const, text: "google/gemini-3-pro      1M context" },
  { kind: "g" as const, text: "google/gemini-3-flash    1M context" },
];

function Arrow() {
  return (
    <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2 6h8M6.5 2.5 10 6l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const angle = (i: number, n: number) => `${(360 / n) * i}deg`;
const model = (i: number) => MODELS[i % MODELS.length] as M;

export default function Home() {
  return (
    <>
      <NavShell>
        <div className="nav-inner">
          <Logo />
          <nav className="nav-links" aria-label="Primary">
            <a href="#cli">Product</a>
            <a href="#providers">Providers</a>
            <a href="#platform">Platform</a>
            <a href="#use-cases">Use cases</a>
            <a href="https://github.com/gholmescodes/coast">GitHub</a>
          </nav>
          <div className="nav-right">
            <a className="login" href="#">
              Log in
            </a>
            <a className="btn btn-white btn-sm" href="#start">
              Get early access
            </a>
          </div>
        </div>
      </NavShell>

      <main>
        {/* Hero: Skydive's ring, with real model marks */}
        <section className="hero">
          <div className="orbit" aria-hidden="true">
            {MODELS.map((m, i) => (
              <Tile
                key={`${m.brand}-${m.label}`}
                tone={m.tone}
                brand={m.brand}
                size={SIZES[i] ?? 60}
                label={m.label}
                style={{ "--a": angle(i, MODELS.length) } as CSSProperties}
              />
            ))}
          </div>
          <div className="hero-copy">
            <h1 className="h1">
              Every model,
              <br />
              one command
            </h1>
            <a href="#start" className="btn btn-white">
              Get early access
            </a>
            <div>
              <a href="#start" className="install">
                {/* biome-ignore lint/performance/noImgElement: tiny static SVG */}
                <img src="/logo-mark.svg" alt="" />
                <span>
                  <code>coast &quot;hello&quot;</code>
                  <small>The Coast CLI for macOS and Linux</small>
                </span>
                <button type="button">Join early access</button>
              </a>
            </div>
          </div>
          <div className="works">
            Works with
            {WORKS_WITH.map((b) => (
              <span key={b} className="logo-chip">
                <Brand name={b} size={15} />
              </span>
            ))}
            <span>+40 more</span>
          </div>
        </section>

        {/* Statement with floating tiles */}
        <section className="statement">
          {FLOATS.map((f) => {
            const m = model(f.i);
            return (
              <div
                key={`${f.i}-${f.x}`}
                className={`float${f.far ? " far" : ""}`}
                style={{ left: f.x, top: f.y, "--d": f.d } as CSSProperties}
              >
                <Tile tone={m.tone} brand={m.brand} size={f.s} label={f.far ? "" : m.label} />
              </div>
            );
          })}
          <div className="wrap">
            <ScrollLit text="Coast isn't another chat app or one more SDK. It's the layer between you and every model: one command to reach them, one router to choose between them, and one gateway to keep them safe. It works on day one and grows with your team." />
          </div>
        </section>

        {/* Hark band: soft sky, frosted glass, prompt slides */}
        <section className="hark">
          <div className="wrap">
            <Reveal className="sky">
              <span className="cloud" style={{ width: 340, height: 200, left: "48%", top: "8%" }} />
              <span
                className="cloud"
                style={{ width: 420, height: 240, right: "-6%", top: "38%" }}
              />
              <div className="media">
                {/* biome-ignore lint/performance/noImgElement: tiny static SVG */}
                <img className="mark" src="/logo-mark.svg" alt="" />
                <div className="screen" aria-hidden="true">
                  <div className="bar">coast · opus-5.5</div>
                  <div className="msg me">Can you take over the release notes this week?</div>
                  <div className="who">claude-opus-5-5</div>
                  <div className="msg ai">
                    On it. I&apos;ll draft them from the merged PRs and flag anything risky before
                    it ships.
                  </div>
                  <div className="msg me">Perfect, thank you</div>
                  <div className="who">/model gemini-3-pro</div>
                  <div className="msg ai">Second pass done. Two notes needed clearer wording.</div>
                </div>
                <a href="#cli" className="more-dark">
                  Learn more
                </a>
              </div>
              <div className="glass-col">
                <div className="glass banner">
                  {/* biome-ignore lint/performance/noImgElement: tiny static SVG */}
                  <img src="/logo-mark.svg" alt="" />
                  <span>Install Coast for the full terminal experience.</span>
                  <a href="#start" className="pill">
                    Install
                  </a>
                </div>
                <div className="hark-title">
                  coast<em>cli</em>
                </div>
                <p className="hark-sub">
                  A new kind of command line for AI. Whatever model you need, let Coast reach it.
                </p>
                <div className="hark-actions">
                  <a href="https://github.com/gholmescodes/coast" className="dark-pill">
                    <Brand name="github" size={15} /> Continue with GitHub
                  </a>
                  <div className="glass-row">
                    <a href="#start" className="glass glass-btn">
                      macOS
                    </a>
                    <a href="#start" className="glass glass-btn">
                      Linux
                    </a>
                  </div>
                </div>
                <p className="hark-note">Prefer the browser? Coast Studio is on the roadmap.</p>
              </div>
              <div className="slides" aria-label="What Coast can do">
                <div className="slides-track">
                  {[...PROMPTS, ...PROMPTS].map((p, i) => {
                    const m = model(p.m);
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: list is duplicated for the loop
                      <div className="glass slide" key={i}>
                        <p>{p.text}</p>
                        <span className="by">
                          <Tile tone={m.tone} brand={m.brand} size={22} label="" />
                          {m.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* Feature: chat with any model */}
        <section className="feature" id="cli">
          <div className="wrap feature-inner">
            <Reveal className="copy">
              <h2 className="h2">Talk to any model</h2>
              <div className="chips">
                {(["anthropic", "gemini", "mistral"] as BrandName[]).map((b) => (
                  <span key={b}>
                    <Brand name={b} size={14} />
                    {b === "anthropic" ? "Anthropic" : b === "gemini" ? "Gemini" : "Mistral"}
                  </span>
                ))}
              </div>
              <p className="lead">
                Claude, GPT, Gemini or a model on your laptop. Same command, same keys, same
                history, wherever the model lives.
              </p>
              <a href="#providers" className="more">
                Learn more <Arrow />
              </a>
            </Reveal>
            <Reveal>
              <div className="window">
                <div className="window-head">
                  <div className="who">
                    <Tile tone="sand" brand="claude" size={30} label="" />
                    <div>
                      <b>claude-opus-5-5</b>
                      <small>via anthropic</small>
                    </div>
                  </div>
                </div>
                <div className="window-body">
                  <div className="bubble-row me">
                    <div className="bubble">Why does my build only fail in CI?</div>
                  </div>
                  <div className="bubble-row ai">
                    <div className="bubble">
                      Your lockfile pins esbuild, but CI installs with a different Node version, so
                      the native binary doesn&apos;t match. Pin Node 22 in the workflow.
                    </div>
                  </div>
                  <div className="meta">812 in / 64 out · 1.9s</div>
                  <div className="switch">/model google/gemini-3-pro · conversation kept</div>
                  <div className="bubble-row me">
                    <div className="bubble">Second opinion?</div>
                  </div>
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* Feature: lock screen, like Skydive's routines */}
        <section className="feature">
          <div className="wrap feature-inner">
            <Reveal className="copy">
              <h2 className="h2">
                Work that runs
                <br />
                while you sleep
              </h2>
              <p className="lead">
                Coming with the runtime: hand Coast a recurring job and it keeps going after you
                close your laptop, then tells you what it did.
              </p>
              <a href="#platform" className="more">
                Explore the runtime <Arrow />
              </a>
            </Reveal>
            <Reveal>
              <div className="phone" aria-hidden="true">
                <div className="wall">
                  <div className="date">Tuesday, September 1</div>
                  <div className="clock">9:41</div>
                  <div className="notes">
                    {[
                      { m: 0, who: "Release notes", what: "Drafted from 23 merged PRs", t: "2m" },
                      { m: 1, who: "Nightly review", what: "3 risky diffs flagged", t: "1h" },
                      {
                        m: 7,
                        who: "Log digest",
                        what: "Summarised locally, nothing sent",
                        t: "3h",
                      },
                      { m: 8, who: "Cost report", what: "Saved 38% by routing", t: "2d" },
                    ].map((n) => {
                      const m = model(n.m);
                      return (
                        <div className="note" key={n.who}>
                          <Tile tone={m.tone} brand={m.brand} size={30} label="" />
                          <div>
                            <b>{n.who}</b>
                            <span>{n.what}</span>
                          </div>
                          <time>{n.t} ago</time>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* Feature: pipelines */}
        <section className="feature">
          <div className="wrap feature-inner">
            <Reveal className="copy">
              <h2 className="h2">
                Built for the terminal
                <br />
                you already use
              </h2>
              <p className="lead">
                Only the answer goes to stdout. Reasoning and usage stay on stderr, so Coast drops
                straight into scripts, hooks and pipelines.
              </p>
              <a href="#" className="more">
                Read the docs <Arrow />
              </a>
            </Reveal>
            <Reveal>
              <div className="window">
                <div className="window-head">
                  <div className="dots">
                    <i />
                    <i />
                    <i />
                  </div>
                  <span className="title">~/project</span>
                </div>
                <TypedTerminal script={PIPE_SCRIPT} />
              </div>
            </Reveal>
          </div>
        </section>

        {/* Feature: router */}
        <section className="feature" id="router">
          <div className="wrap feature-inner">
            <Reveal className="copy">
              <h2 className="h2">A router that picks for you</h2>
              <p className="lead">
                Coming in phase 2. Coast weighs cost, speed and quality for every request, falls
                back when a provider is down, and tells you which model answered.
              </p>
              <a href="#platform" className="more">
                See the roadmap <Arrow />
              </a>
            </Reveal>
            <Reveal className="stack">
              <div className="window">
                <div className="window-head">
                  <div className="who">
                    <Tile tone="lilac" glyph="bars" size={30} label="" />
                    <div>
                      <b>Router</b>
                      <small>route: balanced</small>
                    </div>
                  </div>
                </div>
                <div className="window-body">
                  <div className="bubble-row me">
                    <div className="bubble">Refactor this 2,000-line file into modules.</div>
                  </div>
                  <div className="meta">routing on cost · speed · quality…</div>
                </div>
              </div>
              <div className="window">
                <div className="routes">
                  <div className="pick">
                    <Tile tone="sand" brand="claude" size={22} label="" />
                    claude-opus-5-5
                    <span className="tag">picked</span>
                  </div>
                  <div>
                    <Tile tone="lilac" brand="gemini" size={22} label="" />
                    gemini-3-pro
                    <em>fallback</em>
                  </div>
                  <div>
                    <Tile tone="mint" brand="deepseek" size={22} label="" />
                    deepseek-v4
                    <em>too slow</em>
                  </div>
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* Providers orbit with real marks */}
        <section className="center" id="providers">
          <div className="wrap">
            <Reveal className="center-head">
              <h2 className="h2">Every way to reach a model</h2>
              <p className="lead">
                Direct APIs, cloud platforms, aggregators and local runtimes. Add any
                OpenAI-compatible endpoint in two lines of config.
              </p>
              <a href="#" className="more">
                Explore providers <Arrow />
              </a>
            </Reveal>
            <Reveal className="ring">
              <span className="track" />
              <span className="track inner" />
              <div className="hub">
                {/* biome-ignore lint/performance/noImgElement: tiny static SVG */}
                <img src="/logo-mark.svg" alt="" />
              </div>
              {PROVIDERS.map((p, i) => (
                <div
                  className="node"
                  key={p.name}
                  style={{ "--a": angle(i, PROVIDERS.length) } as CSSProperties}
                >
                  <span className={`dot${p.brand ? "" : " text"}`}>
                    {p.brand ? <Brand name={p.brand} size={22} /> : p.short}
                  </span>
                  <small>{p.name}</small>
                </div>
              ))}
              <div className="window side l">
                <div className="window-head">
                  <div className="who">
                    <Tile tone="lilac" brand="gemini" size={30} label="" />
                    <div>
                      <b>google/gemini-3-pro</b>
                      <small>just now</small>
                    </div>
                  </div>
                </div>
                <div className="window-body">Here&apos;s the migration plan, step by step…</div>
              </div>
              <div className="window side r">
                <div className="window-head">
                  <div className="who">
                    <Tile tone="sage" brand="ollama" size={30} label="" />
                    <div>
                      <b>ollama/llama3</b>
                      <small>on this Mac</small>
                    </div>
                  </div>
                </div>
                <div className="window-body">Summary ready. Nothing left your machine.</div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* Platform ring */}
        <section className="center" id="platform">
          <div className="wrap">
            <Reveal className="center-head">
              <h2 className="h2">Six systems that work as one</h2>
              <p className="lead">
                Start with the CLI today. The router, gateway, harness and runtime plug into the
                same layer as they ship.
              </p>
              <a href="#start" className="more">
                Join early access <Arrow />
              </a>
            </Reveal>
            <Reveal className="team">
              <div className="hub">
                {/* biome-ignore lint/performance/noImgElement: tiny static SVG */}
                <img src="/logo-mark.svg" alt="" />
              </div>
              {SYSTEMS.map((s, i) => (
                <div
                  className="member"
                  key={s.label}
                  style={{ "--a": angle(i, SYSTEMS.length) } as CSSProperties}
                >
                  <Tile tone={s.tone} glyph={s.glyph} size={60} label="" />
                  <span>{s.label}</span>
                  <em>{s.phase}</em>
                </div>
              ))}
            </Reveal>
          </div>
        </section>

        {/* Use cases grid */}
        <section className="cards-sec" id="use-cases">
          <div className="wrap">
            <Reveal className="cards-head">
              <div>
                <h2 className="h2">Start with a use case</h2>
                <p className="lead">
                  Get going in minutes with the things people use Coast for most: commits, reviews,
                  logs, local models and more.
                </p>
              </div>
              <a href="#" className="more">
                Browse all use cases <Arrow />
              </a>
            </Reveal>
            <Reveal className="cards">
              {USE_CASES.map((u) => (
                <a href="#" className="card" key={u.label}>
                  <Tile tone={u.tone} glyph={u.glyph} size={34} label="" />
                  {u.when ? <span className="when">{u.when}</span> : null}
                  <span className="plus">+</span>
                  <h3>{u.label}</h3>
                  <p>{u.text}</p>
                  <div className="runs">
                    {u.runs.map((b) => (
                      <span key={b}>
                        <Brand name={b} size={12} />
                      </span>
                    ))}
                  </div>
                </a>
              ))}
            </Reveal>
          </div>
        </section>

        {/* Companies */}
        <section className="companies" id="companies">
          <div className="wrap">
            <Reveal>
              <h2 className="h2">Coming soon to</h2>
            </Reveal>
            <Reveal className="company-row">
              {COMPANIES.map((c) => (
                <div key={c.name} title={c.name}>
                  <span className="co">
                    <Brand name={c.brand} size={26} />
                    {c.name}
                  </span>
                </div>
              ))}
            </Reveal>
          </div>
        </section>

        {/* CTA */}
        <section className="cta" id="start">
          <div className="wrap">
            <Reveal className="cta-box">
              <div className="inner">
                <h2 className="h1">Let&apos;s set sail</h2>
                <a href="#" className="btn btn-white">
                  Get early access <Arrow />
                </a>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}
