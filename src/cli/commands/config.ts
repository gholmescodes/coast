import type { Command } from "commander";
import { configPath, loadConfig } from "../../config/config.js";
import { green } from "../ui.js";

export function registerConfig(program: Command): void {
  const config = program.command("config").description("Inspect Coast configuration");

  config
    .command("path")
    .description("Print the config file location")
    .action(() => {
      console.log(configPath());
    });

  config
    .command("check")
    .description("Validate the config file")
    .action(async () => {
      const path = configPath();
      const loaded = await loadConfig(path);
      const providers = Object.keys(loaded.providers).length;
      console.log(`${green("ok")} ${path} (${providers} provider${providers === 1 ? "" : "s"})`);
    });
}
