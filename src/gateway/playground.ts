/**
 * The router playground: type a request, see live where it would be routed and why.
 * Self-contained (no external assets) so it works under a strict CSP. Server data is
 * only ever inserted with textContent.
 */
export function playgroundHtml(nonce: string, needsKey: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Coast router playground</title>
<style nonce="${nonce}">
  :root { --blue:#287DEB; --navy:#172D4B; --bg:#F3F8FF; --ice:#E8F2FF; --line:#D6E4F7; --muted:#5B6B82; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--navy); font:15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width:1100px; margin:0 auto; padding:32px 24px 64px; }
  h1 { font-size:22px; margin:0 0 4px; letter-spacing:-.01em; }
  h1 span { color:var(--blue); }
  .sub { color:var(--muted); margin:0 0 24px; }
  .grid { display:grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap:20px; }
  @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
  .card { background:#fff; border:1px solid var(--line); border-radius:14px; padding:18px; }
  textarea { width:100%; min-height:200px; resize:vertical; border:1px solid var(--line); border-radius:10px; padding:12px; font:14px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color:var(--navy); background:var(--bg); }
  textarea:focus, select:focus, input:focus { outline:2px solid var(--blue); outline-offset:1px; }
  .row { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-top:12px; }
  select, input[type=password] { border:1px solid var(--line); border-radius:999px; padding:6px 12px; background:#fff; color:var(--navy); font:inherit; }
  label { color:var(--muted); font-size:14px; display:flex; gap:6px; align-items:center; }
  .chips { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
  .chip { border:1px solid var(--line); background:var(--ice); color:var(--navy); border-radius:999px; padding:4px 12px; font:13px/1.6 inherit; cursor:pointer; }
  .chip:hover { border-color:var(--blue); }
  .pick { font-size:24px; font-weight:650; margin:2px 0; word-break:break-all; }
  .meta { color:var(--muted); font-size:13px; }
  .pill { display:inline-block; background:var(--ice); border-radius:999px; padding:2px 10px; margin:4px 6px 0 0; font-size:13px; }
  .fast { color:#137a3f; }
  ul.reasons { margin:12px 0 0; padding-left:18px; }
  table { width:100%; border-collapse:collapse; margin-top:8px; font-size:13px; }
  td, th { text-align:left; padding:6px 4px; border-bottom:1px solid var(--line); }
  th { color:var(--muted); font-weight:500; }
  .bar { height:6px; background:var(--ice); border-radius:4px; overflow:hidden; min-width:60px; }
  .bar i { display:block; height:100%; background:var(--blue); }
  tr.first td { font-weight:600; }
  .err { color:#B42318; }
  h2 { font-size:14px; margin:18px 0 0; color:var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.06em; }
</style>
</head>
<body>
<main>
  <h1><span>coast</span> router playground</h1>
  <p class="sub">Type a request. The router classifies it and picks a model as you type. No model is called.</p>
  <div class="grid">
    <section class="card">
      <textarea id="prompt" placeholder="e.g. Refactor this function to be async and add tests" autofocus></textarea>
      <div class="chips" id="chips"></div>
      <div class="row">
        <label>Policy
          <select id="policy">
            <option>balanced</option><option>quality</option><option>cheap</option><option>fast</option><option>local</option>
          </select>
        </label>
        <label><input type="checkbox" id="whatif" checked> All providers (uncheck: only ones this gateway can call)</label>
        ${needsKey ? '<label>Gateway key <input type="password" id="key" autocomplete="off"></label>' : ""}
      </div>
    </section>
    <section class="card" aria-live="polite">
      <div class="meta">Routed to</div>
      <div class="pick" id="pick">—</div>
      <div id="pills"></div>
      <ul class="reasons" id="reasons"></ul>
      <h2>Ranking</h2>
      <table><thead><tr><th>Model</th><th>Score</th><th></th></tr></thead><tbody id="ranked"></tbody></table>
      <h2>Skipped</h2>
      <table><tbody id="skipped"></tbody></table>
    </section>
  </div>
</main>
<script nonce="${nonce}">
const samples = {
  "Greeting": "hey, how's it going?",
  "Bug fix": "TypeError: Cannot read properties of undefined (reading 'map') in src/app.tsx — fix this and add a unit test",
  "System design": "Design a distributed rate limiter for a multi-region API gateway. Cover consistency trade-offs, failure modes and edge cases in depth.",
  "Math": "Prove that the sum of the first n odd numbers is n^2, step by step.",
  "Blog post": "Write a blog post announcing our new CLI, friendly tone, 500 words.",
  "Summary": "Summarize the key points of this meeting transcript in 5 bullets: ...",
  "Extract JSON": "Extract every name, email and company from this text as JSON: ...",
  "Translate": "Translate 'where is the train station?' into Japanese",
  "Quick fact": "quick: what's the capital of Australia?",
  "Secrets": "Here is our private key and api_key, check the config for problems",
};
const $ = (id) => document.getElementById(id);
const chips = $("chips");
for (const [name, text] of Object.entries(samples)) {
  const b = document.createElement("button");
  b.className = "chip"; b.type = "button"; b.textContent = name;
  b.addEventListener("click", () => { $("prompt").value = text; route(); });
  chips.append(b);
}
function el(tag, text, cls) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; }
let timer, seq = 0, available;
async function availableProviders(headers) {
  if (!available) {
    const res = await fetch("/v1/models", { headers });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message ?? res.statusText);
    available = [...new Set(data.data.filter((m) => m.available).map((m) => m.provider))];
    if (available.length === 0) available = ["none"];
  }
  return available;
}
async function route() {
  const prompt = $("prompt").value;
  if (!prompt.trim()) return;
  const id = ++seq;
  const headers = { "content-type": "application/json" };
  const key = $("key")?.value; if (key) headers.authorization = "Bearer " + key;
  const t0 = performance.now();
  let data;
  try {
    const body = { prompt, routing: { policy: $("policy").value }, explain: true };
    if (!$("whatif").checked) body.providers = await availableProviders(headers);
    const res = await fetch("/v1/route", { method: "POST", headers, body: JSON.stringify(body) });
    data = await res.json();
    if (!res.ok) throw new Error(data.error?.message ?? res.statusText);
  } catch (e) {
    if (id !== seq) return;
    $("pick").textContent = "—"; $("pills").replaceChildren(); $("ranked").replaceChildren(); $("skipped").replaceChildren();
    $("reasons").replaceChildren(el("li", String(e.message ?? e), "err"));
    return;
  }
  if (id !== seq) return;
  const roundTrip = performance.now() - t0;
  $("pick").textContent = data.model;
  const c = data.classification;
  const pills = [
    ["task", c.task + (c.secondary ? " + " + c.secondary : "")],
    ["complexity", c.complexity],
    ["confidence", c.confidence],
    ["~tokens", c.estimatedTokens],
    ["decided in", data.elapsed_ms.toFixed(3) + " ms"],
    ["round trip", roundTrip.toFixed(1) + " ms"],
    ["fallbacks", data.fallbacks.join(", ") || "none"],
  ];
  $("pills").replaceChildren(...pills.map(([k, v]) => el("span", k + ": " + v, "pill" + (k === "decided in" ? " fast" : ""))));
  $("reasons").replaceChildren(...data.reasons.map((r) => el("li", r)));
  const max = Math.max(...data.ranked.map((r) => r.score), 0.001);
  $("ranked").replaceChildren(...data.ranked.slice(0, 10).map((r, i) => {
    const tr = el("tr", undefined, i === 0 ? "first" : "");
    tr.append(el("td", r.label + "  (" + r.model + ")"), el("td", String(r.score)));
    const td = el("td"); const bar = el("div", undefined, "bar"); const fill = el("i");
    fill.style.width = Math.max(2, (r.score / max) * 100) + "%"; bar.append(fill); td.append(bar); tr.append(td);
    return tr;
  }));
  $("skipped").replaceChildren(...data.skipped.map((s) => { const tr = el("tr"); tr.append(el("td", s.model), el("td", s.reason)); return tr; }));
}
$("prompt").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(route, 120); });
$("policy").addEventListener("change", route);
$("whatif").addEventListener("change", route);
$("prompt").value = samples["Bug fix"]; route();
</script>
</body>
</html>`;
}
