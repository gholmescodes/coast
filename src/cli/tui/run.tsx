import { readFileSync } from "node:fs";
import { render } from "ink";
import type { ModelClient } from "../../client/model-client.js";
import type { ModelRef } from "../../core/types.js";
import { App } from "./app.js";

function version(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** Start the full-screen chat UI and resolve when the user quits. */
export async function startTui(
  client: ModelClient,
  model: ModelRef,
  system?: string,
): Promise<void> {
  const instance = render(
    <App client={client} model={model} version={version()} {...(system ? { system } : {})} />,
    { exitOnCtrlC: false },
  );
  await instance.waitUntilExit();
}
