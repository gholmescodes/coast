import type { Command } from "commander";
import { PRESETS, type ProviderPreset } from "../../providers/registry.js";
import { dim, green } from "../ui.js";

/** Describe where a provider's credentials would come from, never printing a value. */
export function credentialStatus(
  preset: ProviderPreset,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (preset.local) return dim("local · no key needed");
  const names = [
    ...(preset.apiKeyEnv ? [preset.apiKeyEnv] : []),
    ...(preset.credentials?.env ?? []),
  ];
  const found = names.find((name) => env[name]);
  const note = preset.credentials?.note ? dim(` · ${preset.credentials.note}`) : "";
  if (found) return `${green("✓")} ${dim(`from $${found}`)}${note}`;
  const wanted = preset.apiKeyEnv ?? preset.credentials?.env[0];
  return `${dim(wanted ? `not set ($${wanted})` : "not set")}${note}`;
}

export function registerAuth(program: Command): void {
  const auth = program.command("auth").description("Manage provider credentials");

  auth
    .command("list")
    .description("Show where each provider's credentials come from (never prints a key)")
    .action(() => {
      for (const [id, preset] of Object.entries(PRESETS)) {
        console.log(`${id.padEnd(14)} ${preset.label.padEnd(20)} ${credentialStatus(preset)}`);
      }
    });
}
