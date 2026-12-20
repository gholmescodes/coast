import type { Command } from "commander";
import { DirectClient } from "../../client/model-client.js";
import { loadConfig } from "../../config/config.js";
import { formatModelRef } from "../../core/types.js";
import { dim } from "../ui.js";

export function registerModels(program: Command): void {
  program
    .command("models")
    .description("List models available from a provider (e.g. coast models openai)")
    .argument("[provider]", "provider to list")
    .option("-p, --provider <id>", "provider to list", "anthropic")
    .action(async (positional: string | undefined, options: { provider: string }) => {
      const client = new DirectClient(await loadConfig());
      const models = await client.models(positional ?? options.provider);
      for (const model of models) {
        const context = model.contextWindow
          ? `${Math.round(model.contextWindow / 1000)}K context`
          : "context unknown";
        console.log(
          `${formatModelRef(model.ref).padEnd(40)} ${dim(`${model.displayName ?? ""} · ${context}`)}`,
        );
      }
    });
}
