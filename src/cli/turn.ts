import type { ModelClient } from "../client/model-client.js";
import { CoastError } from "../core/errors.js";
import type { FinishReason, Message, ModelRef, Usage } from "../core/types.js";
import { formatModelRef } from "../core/types.js";
import { dim } from "./ui.js";

export type TurnResult = {
  text: string;
  servedBy: ModelRef;
  usage: Usage | undefined;
  finish: FinishReason | undefined;
  elapsedMs: number;
  cancelled: boolean;
};

export type TurnOptions = {
  client: ModelClient;
  model: ModelRef;
  system?: string;
  messages: Message[];
  signal?: AbortSignal;
  out?: NodeJS.WritableStream & { isTTY?: boolean };
  err?: NodeJS.WritableStream & { isTTY?: boolean };
};

/** Stream one assistant turn to the terminal. Text goes to stdout; reasoning and metadata to stderr. */
export async function runTurn(options: TurnOptions): Promise<TurnResult> {
  const out = options.out ?? process.stdout;
  const err = options.err ?? process.stderr;
  const showMeta = Boolean(err.isTTY);
  const started = Date.now();

  let text = "";
  let servedBy = options.model;
  let usage: Usage | undefined;
  let finish: FinishReason | undefined;
  let inReasoning = false;
  let cancelled = false;

  try {
    const stream = options.client.stream(
      options.model,
      { messages: options.messages, ...(options.system ? { system: options.system } : {}) },
      options.signal,
    );
    for await (const event of stream) {
      switch (event.type) {
        case "route":
          servedBy = event.model;
          if (showMeta) {
            const line = event.fallbackFrom
              ? `↪ ${event.reasons[0] ?? "failed"}; trying ${formatModelRef(event.model)}`
              : `→ ${formatModelRef(event.model)} · ${event.reasons[0] ?? ""}${event.elapsedMs !== undefined ? ` · routed in ${event.elapsedMs.toFixed(2)}ms` : ""}`;
            err.write(`${dim(line)}\n`);
          }
          break;
        case "start":
          servedBy = event.model;
          break;
        case "reasoning":
          if (showMeta) {
            if (!inReasoning) {
              err.write(dim("thinking… "));
              inReasoning = true;
            }
            err.write(dim(event.text));
          }
          break;
        case "text":
          if (inReasoning) {
            err.write("\n\n");
            inReasoning = false;
          }
          text += event.text;
          out.write(event.text);
          break;
        case "usage":
          usage = event.usage;
          break;
        case "finish":
          finish = event.reason;
          break;
      }
    }
  } catch (error) {
    if (error instanceof CoastError && error.class === "cancelled") {
      cancelled = true;
    } else {
      if (text) out.write("\n");
      throw error;
    }
  }

  if (text && !text.endsWith("\n")) out.write("\n");
  const elapsedMs = Date.now() - started;

  if (showMeta) {
    const parts = [formatModelRef(servedBy)];
    if (usage) parts.push(`${usage.inputTokens} in / ${usage.outputTokens} out`);
    parts.push(`${(elapsedMs / 1000).toFixed(1)}s`);
    if (cancelled) parts.push("cancelled");
    if (finish === "length") parts.push("cut off at max tokens");
    if (finish === "refusal") parts.push("declined");
    err.write(`${dim(parts.join(" · "))}\n`);
  }

  return { text, servedBy, usage, finish, elapsedMs, cancelled };
}
