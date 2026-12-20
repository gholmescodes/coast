import type { Message } from "../core/types.js";
import { TASKS, type Task } from "./catalog.js";

/**
 * What the router knows about a request. Built from cheap text signals only (no
 * model call), so classifying takes well under a millisecond.
 */
export type Classification = {
  task: Task;
  /** Runner-up task when the request mixes two, e.g. code + analysis. */
  secondary: Task | undefined;
  /** 0–1: how sure the classifier is about `task`. */
  confidence: number;
  /** 0 (trivial) to 1 (hard, multi-step). */
  complexity: number;
  /** Rough token count of everything sent (system + history + prompt). */
  estimatedTokens: number;
  /** Multi-step reasoning would help. */
  needsReasoning: boolean;
  /** The user asked for a quick or short answer. */
  wantsSpeed: boolean;
  /** Looks like it contains secrets or personal data. */
  sensitive: boolean;
  /** Which signals fired, for explanations. */
  signals: string[];
};

type Rule = { task: Task; weight: number; pattern: RegExp; name: string };

const RULES: Rule[] = [
  // code
  { task: "code", weight: 4, pattern: /```/, name: "code block" },
  {
    task: "code",
    weight: 3,
    pattern:
      /\b(function|def|class|import|const|let|var|return|async|await|interface|struct|impl|fn|public static)\b[^\n]{0,80}[({=:;]/,
    name: "code syntax",
  },
  {
    task: "code",
    weight: 3,
    pattern:
      /\b(Traceback|TypeError|SyntaxError|NullPointerException|segfault|stack trace|undefined is not|cannot find module|compile error|exit code)\b/i,
    name: "error output",
  },
  {
    task: "code",
    weight: 2,
    pattern:
      /\b(bug|debug|refactor|implement|unit tests?|regex|api endpoint|function|script|compiler?|deploy|dockerfile|sql query|typescript|javascript|python|rust|golang|java|c\+\+|react|node\.?js|npm|pnpm|git)\b/i,
    name: "programming terms",
  },
  {
    task: "code",
    weight: 2,
    pattern: /\.(ts|tsx|js|py|rs|go|java|rb|cpp|sql|sh|yaml|yml)\b/,
    name: "file names",
  },

  // reasoning / math
  {
    task: "reasoning",
    weight: 3,
    pattern:
      /\b(prove|proof|theorem|lemma|integral|derivative|equation|probability|combinatoric|eigen\w*|matrix|optimi[sz]e|minimi[sz]e|maximi[sz]e)\b/i,
    name: "math terms",
  },
  { task: "reasoning", weight: 3, pattern: /\d+\s*[-+*/^×÷]\s*\d+|[=≤≥≠∑∫√]/, name: "arithmetic" },
  {
    task: "reasoning",
    weight: 2,
    pattern:
      /\b(solve|calculate|compute|step[- ]by[- ]step|logic puzzle|riddle|deduce|how many|what is the probability)\b/i,
    name: "problem solving",
  },

  // writing
  {
    task: "writing",
    weight: 4,
    pattern:
      /\b(write|draft|compose|create)\b.{0,30}\b(story|poem|essay|blog|post|email|letter|speech|script|song|tweet|caption|bio|cover letter|newsletter|announcement|copy)\b/i,
    name: "writing request",
  },
  {
    task: "writing",
    weight: 2,
    pattern:
      /\b(rewrite|reword|rephrase|proofread|polish|make it (sound|more)|tone|creative|catchy|slogan|tagline)\b/i,
    name: "editing",
  },

  // analysis
  {
    task: "analysis",
    weight: 3,
    pattern:
      /\b(analy[sz]e|analysis|compare|comparison|evaluate|assess|trade-?offs?|pros and cons|critique|review|implications|root cause|strategy|recommend|design (a|an|the)|architect\w*)\b/i,
    name: "analysis terms",
  },
  {
    task: "analysis",
    weight: 2,
    pattern: /\b(why (does|do|is|are|did)|what (caused|explains))\b/i,
    name: "why question",
  },

  // summarize
  {
    task: "summarize",
    weight: 4,
    pattern:
      /\b(summari[sz]e|summary|tl;?dr|key (points|takeaways)|recap|condense|in (a few|\d+) (sentences|bullets|words))\b/i,
    name: "summary request",
  },

  // extract
  {
    task: "extract",
    weight: 4,
    pattern:
      /\b(extract|parse|pull out|list (all|every)|find all|classify|categori[sz]e|tag each|label each)\b/i,
    name: "extraction request",
  },
  {
    task: "extract",
    weight: 2,
    pattern: /\b(json|csv|yaml|table|schema|fields?|columns?)\b/i,
    name: "structured output",
  },

  // translate
  {
    task: "translate",
    weight: 5,
    pattern:
      /\b(translate|translation)\b|\b(in|into|to) (english|spanish|french|german|italian|portuguese|japanese|chinese|mandarin|korean|arabic|hindi|russian|dutch|swedish|polish|turkish)\b/i,
    name: "translation",
  },

  // chat
  {
    task: "chat",
    weight: 3,
    pattern:
      /^\s*(hi|hey|hello|yo|thanks|thank you|good (morning|afternoon|evening)|how are you|what's up|sup)\b/i,
    name: "greeting",
  },
];

const HARD =
  /\b(complex|detailed|thorough|in[- ]depth|comprehensive|production[- ]ready|architecture|design (a|an|the)\b|system design|end[- ]to[- ]end|edge cases|rigorous|carefully|scal(e|able|ability)|concurren\w*|race condition|distributed|consistency|trade-?offs|failure modes|security audit|migrat\w+|optimi[sz]\w*|performance|multi[- ]step)\b/gi;
const EASY =
  /\b(quick(ly)?|brief(ly)?|short|simple|one (line|word|sentence)|just tell me|tl;?dr|eli5)\b/i;
const SPEED = /\b(quick(ly)?|fast|asap|brief(ly)?|short answer|one (line|word|sentence))\b/i;
const LONG_FORM = /\b(\d{3,} words|essay|article|blog post|chapter|report|whitepaper)\b/i;
const SENSITIVE =
  /\b(password|passwd|api[_ -]?key|secret|ssn|social security|credit card|medical record|diagnos\w+|confidential|private key|-----BEGIN [A-Z ]*PRIVATE KEY-----)\b/i;
const STEPS = /(^|\n)\s*(\d+[.)]|[-*•])\s+/g;

/**
 * Only scan this much of a long prompt: the start and the end carry the instruction.
 * This bounds classification time no matter how large the request is.
 */
const HEAD = 4_000;
const TAIL = 1_500;

/** The scanned window of a message, without ever joining or copying the whole text. */
function window(parts: { text: string }[]): { text: string; length: number } {
  let length = 0;
  for (const part of parts) length += part.text.length;
  if (parts.length === 1 && parts[0]) {
    const only = parts[0].text;
    return {
      text: length <= HEAD + TAIL ? only : `${only.slice(0, HEAD)}\n${only.slice(-TAIL)}`,
      length,
    };
  }
  let head = "";
  for (const part of parts) {
    if (head.length >= HEAD) break;
    head += part.text.slice(0, HEAD - head.length);
  }
  const lastPart = parts.at(-1)?.text ?? "";
  return { text: length <= HEAD + TAIL ? head : `${head}\n${lastPart.slice(-TAIL)}`, length };
}

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 3.5);
}

export function classify(messages: Message[], system?: string): Classification {
  let totalChars = system?.length ?? 0;
  let last: Message | undefined;
  for (const message of messages) {
    for (const part of message.content) totalChars += part.text.length;
    if (message.role === "user") last = message;
  }
  const { text, length: promptLength } = window(last?.content ?? []);

  const scores = Object.fromEntries(TASKS.map((task) => [task, 0])) as Record<Task, number>;
  const signals: string[] = [];
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      scores[rule.task] += rule.weight;
      signals.push(rule.name);
    }
  }

  // A long pasted document with a short instruction is usually a summary or extraction job.
  if (promptLength > 6_000 && scores.summarize === 0 && scores.extract === 0 && scores.code < 4) {
    scores.summarize += 2;
    signals.push("long document");
  }

  const ranked = TASKS.map((task) => [task, scores[task]] as const).sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  const topScore = first?.[1] ?? 0;
  const task: Task = topScore > 0 && first ? first[0] : "chat";
  const secondary = second && second[1] > 0 && second[1] >= topScore / 2 ? second[0] : undefined;
  const confidence = topScore === 0 ? 0.3 : topScore / (topScore + (second?.[1] ?? 0) + 1);

  // Complexity: length, structure, how many difficulty markers, and the kind of task.
  let complexity = Math.min(promptLength / 3_000, 0.3);
  const steps = text.match(STEPS)?.length ?? 0;
  complexity += Math.min(steps * 0.04, 0.16);
  complexity += Math.min(((text.match(/\?/g)?.length ?? 0) - 1) * 0.04, 0.12);
  const hard = new Set((text.match(HARD) ?? []).map((m) => m.toLowerCase()));
  if (hard.size) {
    complexity += Math.min(hard.size * 0.15, 0.6);
    // Several independent difficulty markers mean a genuinely hard request.
    if (hard.size >= 3) complexity = Math.max(complexity, 0.65);
    signals.push(`${hard.size} difficulty marker${hard.size > 1 ? "s" : ""}`);
  }
  if (EASY.test(text)) {
    complexity -= 0.25;
    signals.push("asks for brevity");
  }
  if (task === "reasoning") complexity = Math.max(complexity + 0.2, 0.55);
  if (task === "code") complexity += topScore >= 5 ? 0.25 : 0.1;
  if (task === "analysis") complexity += 0.15;
  if (task === "writing" && LONG_FORM.test(text)) complexity += 0.1;
  if (task === "chat" && promptLength < 80) complexity = Math.min(complexity, 0.1);
  if (messages.length > 6) complexity += 0.05;
  complexity = Math.max(0, Math.min(1, complexity));

  const sensitive = SENSITIVE.test(text);
  if (sensitive) signals.push("sensitive data");

  return {
    task,
    secondary,
    confidence: Math.round(confidence * 100) / 100,
    complexity: Math.round(complexity * 100) / 100,
    estimatedTokens: estimateTokens(totalChars),
    needsReasoning: task === "reasoning" || complexity >= 0.6,
    wantsSpeed: SPEED.test(text),
    sensitive,
    signals,
  };
}
