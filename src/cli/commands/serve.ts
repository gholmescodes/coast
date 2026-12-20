import type { Command } from "commander";
import { loadConfig } from "../../config/config.js";
import { CoastError } from "../../core/errors.js";
import { createGateway, isLoopback } from "../../gateway/server.js";
import { RoutedClient } from "../../router/routed-client.js";
import { buildRouter } from "../../router/setup.js";
import { accent, dim } from "../ui.js";

type ServeOptions = { port: string; host: string };

export function registerServe(program: Command): void {
  program
    .command("serve")
    .description("Run the Coast gateway: one HTTP API in front of every model, with routing")
    .option("--port <port>", "port to listen on", "7878")
    .option(
      "--host <host>",
      "interface to bind (anything but localhost needs $COAST_GATEWAY_KEY)",
      "127.0.0.1",
    )
    .action(async (options: ServeOptions) => {
      const config = await loadConfig();
      const apiKey = process.env.COAST_GATEWAY_KEY || undefined;
      if (!isLoopback(options.host) && !apiKey) {
        throw new CoastError(
          "config",
          `Refusing to serve on ${options.host} without a key. Set COAST_GATEWAY_KEY, or bind to 127.0.0.1.`,
        );
      }
      if (apiKey && apiKey.length < 24) {
        throw new CoastError(
          "config",
          "COAST_GATEWAY_KEY is too short; use at least 24 random characters.",
        );
      }
      const port = Number(options.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new CoastError("config", `Invalid port "${options.port}".`);
      }

      const client = new RoutedClient(config);
      const server = createGateway({
        client,
        whatIf: buildRouter(config, { whatIf: true }),
        ...(apiKey ? { apiKey } : {}),
        log: (line) => console.error(dim(`${new Date().toISOString()} ${line}`)),
      });
      server.listen(port, options.host, () => {
        const url = `http://${options.host.includes(":") ? `[${options.host}]` : options.host}:${port}`;
        console.error(`${accent("coast gateway")} ${url}`);
        console.error(dim(`  playground  ${url}/`));
        console.error(dim("  POST /v1/chat   POST /v1/route   GET /v1/models"));
        console.error(
          dim(apiKey ? "  auth: Bearer $COAST_GATEWAY_KEY" : "  auth: none (loopback only)"),
        );
      });
      const stop = () => server.close(() => process.exit(0));
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
}
