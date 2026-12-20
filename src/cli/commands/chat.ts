import { createInterface } from "node:readline";
import type { Command } from "commander";
import type { ModelClient } from "../../client/model-client.js";
import { loadConfig } from "../../config/config.js";
import { CoastError } from "../../core/errors.js";
import type { Message, ModelRef, Usage } from "../../core/types.js";
import { formatModelRef } from "../../core/types.js";
import { RoutedClient } from "../../router/routed-client.js";
import { runTurn } from "../turn.js";
import { accent, bold, dim, errorLine } from "../ui.js";

type ChatOptions = { model?: string; system?: string; plain?: boolean };

export function registerChat(program: Command): void {
  program
    .command("chat", { isDefault: true })
    .description("Chat with a model (interactive, or one-shot with a prompt or piped input)")
    .argument("[prompt...]", "prompt for a one-shot answer")
    .option(
      "-m, --model <provider/model>",
      "model to use, an alias, or auto[/balanced|quality|cheap|fast|local] to route",
    )
    .option("-s, --system <text>", "system prompt")
    .option("--plain", "use the simple line-by-line chat instead of the full-screen UI")
    .action(async (prompt: string[], options: ChatOptions) => {
      const config = await loadConfig();
      const client = new RoutedClient(config);
      const model = client.resolve(options.model);

      const piped = process.stdin.isTTY ? "" : await readStdin();
      const text = [prompt.join(" "), piped].filter((part) => part.trim() !== "").join("\n\n");

      if (text) {
        await oneShot(client, model, text, options.system);
      } else if (process.stdin.isTTY && process.stdout.isTTY && !options.plain) {
        // Loaded only here so one-shot and piped runs don't pay for React and Ink.
        const { startTui } = await import("../tui/run.js");
        await startTui(client, model, options.system);
      } else if (process.stdin.isTTY) {
        await interactive(client, model, options.system);
      } else {
        throw new CoastError("invalid_request", "Nothing to send: stdin was empty.");
      }
    });
}

async function oneShot(client: ModelClient, model: ModelRef, text: string, system?: string) {
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once("SIGINT", onSigint);
  try {
    await runTurn({
      client,
      model,
      messages: [{ role: "user", content: [{ type: "text", text }] }],
      signal: controller.signal,
      ...(system ? { system } : {}),
    });
  } finally {
    process.off("SIGINT", onSigint);
  }
}

const HELP = `${bold("Commands")}
  /model <provider/model>  switch model (the conversation carries over); /model auto routes
  /new                     start a new conversation
  /system <text>           set the system prompt (empty to clear)
  /usage                   tokens used in this conversation
  /help                    show this help
  /exit                    quit (or Ctrl-D)
Ctrl-C stops a response; Ctrl-C on an empty line quits.`;

async function interactive(client: ModelClient, initialModel: ModelRef, initialSystem?: string) {
  let model = initialModel;
  let system = initialSystem;
  let messages: Message[] = [];
  const totals: Usage = { inputTokens: 0, outputTokens: 0 };
  let current: AbortController | undefined;

  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const prompt = () => {
    rl.setPrompt(accent("› "));
    rl.prompt();
  };

  rl.on("SIGINT", () => {
    if (current) {
      current.abort();
    } else if (rl.line === "") {
      rl.close();
    } else {
      rl.write(null, { ctrl: true, name: "u" }); // clear the line
    }
  });

  console.log(`${accent("coast")} ${dim(`· ${formatModelRef(model)} · /help for commands`)}`);
  prompt();

  for await (const raw of rl) {
    const line = raw.trim();
    if (line === "") {
      prompt();
      continue;
    }

    if (line.startsWith("/")) {
      const [command = "", ...rest] = line.slice(1).split(/\s+/);
      const arg = rest.join(" ");
      try {
        switch (command) {
          case "exit":
          case "quit":
            rl.close();
            return;
          case "help":
            console.log(HELP);
            break;
          case "new":
            messages = [];
            console.log(dim("New conversation."));
            break;
          case "model":
            if (!arg) {
              console.log(formatModelRef(model));
            } else {
              model = client.resolve(arg);
              console.log(dim(`Now using ${formatModelRef(model)}.`));
            }
            break;
          case "system":
            system = arg || undefined;
            console.log(dim(system ? "System prompt set." : "System prompt cleared."));
            break;
          case "usage":
            console.log(
              dim(`${totals.inputTokens} in / ${totals.outputTokens} out across this session`),
            );
            break;
          default:
            console.log(dim(`Unknown command /${command}. Try /help.`));
        }
      } catch (error) {
        printError(error);
      }
      prompt();
      continue;
    }

    messages.push({ role: "user", content: [{ type: "text", text: line }] });
    current = new AbortController();
    rl.pause();
    try {
      const result = await runTurn({
        client,
        model,
        messages,
        signal: current.signal,
        ...(system ? { system } : {}),
      });
      if (result.text) {
        messages.push({ role: "assistant", content: [{ type: "text", text: result.text }] });
      } else {
        messages.pop(); // nothing came back: drop the unanswered question
      }
      if (result.usage) {
        totals.inputTokens += result.usage.inputTokens;
        totals.outputTokens += result.usage.outputTokens;
      }
    } catch (error) {
      messages.pop();
      printError(error);
    } finally {
      current = undefined;
      rl.resume();
    }
    prompt();
  }
}

function printError(error: unknown): void {
  if (error instanceof CoastError) {
    console.error(errorLine(error.message));
  } else {
    throw error;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
