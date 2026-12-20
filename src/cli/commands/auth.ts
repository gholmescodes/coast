import type { Command } from "commander";
import { PRESETS } from "../../providers/registry.js";
import { dim, green } from "../ui.js";

export function registerAuth(program: Command): void {
  const auth = program.command("auth").description("Manage provider API keys");

  auth
    .command("list")
    .description("Show which providers have a key available (never prints the key)")
    .action(() => {
      for (const [id, preset] of Object.entries(PRESETS)) {
        const env = preset.apiKeyEnv;
        const status = !env
          ? dim("no key needed")
          : process.env[env]
            ? `${green("✓")} ${dim(`from $${env}`)}`
            : dim(`not set ($${env})`);
        console.log(`${id.padEnd(12)} ${preset.label.padEnd(16)} ${status}`);
      }
    });
}
