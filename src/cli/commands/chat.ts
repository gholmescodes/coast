import type { Command } from "commander";
import { loadConfig } from "../../config/config.js";
import { CoastError } from "../../core/errors.js";
import { formatModelRef, parseModelRef } from "../../core/types.js";
import { accent, dim } from "../ui.js";

export function registerChat(program: Command): void {
  program
    .command("chat", { isDefault: true })
    .description("Chat with a model (interactive, or one-shot with a prompt)")
    .argument("[prompt...]", "prompt for a one-shot answer")
    .option("-m, --model <provider/model>", "model to use")
    .action(async (prompt: string[], options: { model?: string }) => {
      const config = await loadConfig();
      const selected = options.model ?? config.default_model;
      if (!selected) {
        throw new CoastError(
          "config",
          "No model selected. Pass --model provider/model or set default_model in your config.",
        );
      }
      const alias = config.aliases[selected];
      const ref = parseModelRef(alias ?? selected);
      const mode = prompt.length > 0 ? "one-shot" : "interactive";
      console.log(`${accent("coast")} ${dim(`${mode} · ${formatModelRef(ref)}`)}`);
      console.log(
        dim("Provider adapters are not wired up yet. Chat arrives in the next milestone."),
      );
    });
}
