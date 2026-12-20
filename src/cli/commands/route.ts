import type { Command } from "commander";
import { loadConfig } from "../../config/config.js";
import { CoastError } from "../../core/errors.js";
import { formatModelRef } from "../../core/types.js";
import { isPolicy, POLICIES, type Policy, type Router } from "../../router/router.js";
import { buildRouter } from "../../router/setup.js";
import { accent, bold, dim, green, red } from "../ui.js";

/** Sample requests for --bench and for a quick look at routing across task types. */
export const SAMPLES: Record<string, string> = {
  greeting: "hey, how's it going?",
  "quick fact": "quick: what's the capital of Australia?",
  "bug fix":
    "TypeError: Cannot read properties of undefined (reading 'map') in src/app.tsx — fix this and add a unit test",
  "system design":
    "Design a distributed rate limiter for a multi-region API gateway. Cover consistency trade-offs, failure modes and edge cases in depth.",
  math: "Prove that the sum of the first n odd numbers is n^2, step by step.",
  "blog post": "Write a blog post announcing our new CLI, friendly tone, 500 words.",
  summary: `Summarize the key points of this transcript in 5 bullets:\n${"We discussed the launch plan and pricing. ".repeat(400)}`,
  extraction:
    "Extract every name, email and company from this text as JSON: Ana (ana@x.io, Acme)...",
  translation: "Translate 'where is the train station?' into Japanese",
  "huge context": `Analyze this codebase dump and find the race condition:\n${"function f() { return shared++; }\n".repeat(60_000)}`,
};

type RouteOptions = { policy?: string; available?: boolean; bench?: boolean; all?: boolean };

export function registerRoute(program: Command): void {
  program
    .command("route")
    .description("Show which model a request would be routed to, and why (no model is called)")
    .argument("[prompt...]", "the request to route (or pipe it in)")
    .option("-p, --policy <policy>", `routing policy: ${POLICIES.join(", ")}`)
    .option("--available", "only consider providers you have credentials for")
    .option("--all", "route every built-in sample request")
    .option("--bench", "measure routing speed over the sample requests")
    .action(async (words: string[], options: RouteOptions) => {
      const config = await loadConfig();
      const router = buildRouter(config, { whatIf: !options.available });
      const policy = options.policy;
      if (policy !== undefined && !isPolicy(policy)) {
        throw new CoastError(
          "invalid_request",
          `Unknown policy "${policy}". Use one of: ${POLICIES.join(", ")}.`,
        );
      }

      if (options.bench) return bench(router, policy);
      if (options.all) return routeSamples(router, policy);

      const piped = process.stdin.isTTY ? "" : await readStdin();
      const prompt = [words.join(" "), piped].filter((p) => p.trim()).join("\n\n");
      if (!prompt) return routeSamples(router, policy);
      show(router, prompt, policy);
    });
}

function show(router: Router, prompt: string, policy: Policy | undefined): void {
  const d = router.route({
    messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    ...(policy ? { policy } : {}),
  });
  const c = d.classification;
  console.log(
    `${accent("→")} ${bold(formatModelRef(d.model))}  ${dim(`${d.elapsedMs.toFixed(3)}ms · ${d.policy}`)}`,
  );
  console.log(
    dim(
      `  task ${c.task}${c.secondary ? `+${c.secondary}` : ""} · complexity ${c.complexity} · confidence ${c.confidence} · ~${c.estimatedTokens} tokens`,
    ),
  );
  for (const reason of d.reasons) console.log(`  ${reason}`);
  if (d.fallbacks.length)
    console.log(dim(`  fallbacks: ${d.fallbacks.map(formatModelRef).join(" → ")}`));
  console.log(dim("  ranking:"));
  for (const c of d.ranked.slice(0, 6)) {
    const b = c.breakdown;
    console.log(
      dim(
        `    ${String(c.score).padStart(6)}  ${formatModelRef(c.profile.ref).padEnd(36)} quality ${b.quality} · cost ${b.cost} · speed ${b.speed} · fit ${b.fit}`,
      ),
    );
  }
  if (d.skipped.length) {
    const counts = new Map<string, number>();
    for (const s of d.skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
    console.log(dim(`  skipped: ${[...counts].map(([r, n]) => `${n} (${r})`).join("; ")}`));
  }
}

function routeSamples(router: Router, policy: Policy | undefined): void {
  for (const [name, prompt] of Object.entries(SAMPLES)) {
    const d = router.route({
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      ...(policy ? { policy } : {}),
    });
    const c = d.classification;
    console.log(
      `${name.padEnd(14)} ${accent(formatModelRef(d.model).padEnd(36))} ${dim(`${c.task.padEnd(9)} complexity ${c.complexity.toFixed(2)} · ${d.elapsedMs.toFixed(3)}ms`)}`,
    );
  }
}

/** Route every sample many times and report latency percentiles against the 20ms budget. */
function bench(router: Router, policy: Policy | undefined): void {
  const requests = Object.values(SAMPLES).map((text) => ({
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text }] }],
    ...(policy ? { policy } : {}),
  }));
  for (let i = 0; i < 200; i++) router.route(requests[i % requests.length] ?? { messages: [] }); // warm up
  const times: number[] = [];
  const rounds = 500;
  for (let i = 0; i < rounds; i++) {
    for (const request of requests) {
      const t = performance.now();
      router.route(request);
      times.push(performance.now() - t);
    }
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))] ?? 0;
  const max = times.at(-1) ?? 0;
  const budget = 20;
  console.log(
    `${times.length} routing decisions over ${requests.length} sample requests (incl. a ~2 MB prompt)`,
  );
  console.log(
    `  p50 ${at(0.5).toFixed(3)}ms · p99 ${at(0.99).toFixed(3)}ms · max ${max.toFixed(3)}ms`,
  );
  console.log(
    max < budget
      ? green(`  ✓ every decision under the ${budget}ms budget`)
      : red(`  ✗ slowest decision over the ${budget}ms budget`),
  );
  if (max >= budget) process.exitCode = 1;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
