#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Command } from "commander";
import { CoastError } from "../core/errors.js";
import { registerAdmin } from "./commands/admin.js";
import { registerAuth } from "./commands/auth.js";
import { registerChat } from "./commands/chat.js";
import { registerConfig } from "./commands/config.js";
import { registerModels } from "./commands/models.js";
import { registerRoute } from "./commands/route.js";
import { registerServe } from "./commands/serve.js";
import { errorLine } from "./ui.js";

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  version: string;
};

const program = new Command()
  .name("coast")
  .description("Coast: chat with any AI model from your terminal.")
  .version(pkg.version, "-v, --version");

registerChat(program);
registerModels(program);
registerAuth(program);
registerConfig(program);
registerRoute(program);
registerServe(program);
registerAdmin(program);

try {
  await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CoastError) {
    console.error(errorLine(error.message));
    process.exitCode = 1;
  } else {
    throw error;
  }
}
