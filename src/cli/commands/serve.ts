import type { Command } from "commander";
import { loadConfig } from "../../config/config.js";
import { CoastError } from "../../core/errors.js";
import { createGateway, isLoopback } from "../../gateway/server.js";
import { defaultDbPath, Store } from "../../gateway/store.js";
import { RoutedClient } from "../../router/routed-client.js";
import { availableProviders, buildRouter } from "../../router/setup.js";
import { accent, dim } from "../ui.js";

type ServeOptions = { port: string; host: string; dev?: boolean; db?: string; cors?: string[] };

export function registerServe(program: Command): void {
  program
    .command("serve")
    .description("Run the Coast API gateway: chat, routing, usage and rate limits for every model")
    .option("--port <port>", "port to listen on", "7878")
    .option("--host <host>", "interface to bind", "127.0.0.1")
    .option("--dev", "local development: no API keys needed (loopback only)")
    .option("--db <path>", `database for users, keys and usage (default ${defaultDbPath()})`)
    .option("--cors <origin...>", "browser origins allowed to call the API")
    .action(async (options: ServeOptions) => {
      if (options.dev && !isLoopback(options.host)) {
        throw new CoastError(
          "config",
          "--dev turns off API keys, so it only binds to 127.0.0.1, ::1 or localhost.",
        );
      }
      const port = Number(options.port);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new CoastError("config", `Invalid port "${options.port}".`);
      }

      const config = await loadConfig();
      const store = await Store.open(options.db ?? defaultDbPath());
      const gateway = createGateway({
        store,
        client: new RoutedClient(config),
        productRouter: buildRouter(config, { whatIf: true }),
        availableProviders: availableProviders(config),
        ...(options.cors ? { corsOrigins: options.cors } : {}),
        ...(options.dev ? { dev: true } : {}),
        // One JSON line per request: ids, model, tokens, timing. Never prompt or answer text.
        log: (entry) =>
          process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`),
      });

      gateway.server.on("error", (error: NodeJS.ErrnoException) => {
        console.error(
          error.code === "EADDRINUSE" ? `Port ${port} is already in use.` : error.message,
        );
        process.exit(1);
      });
      gateway.server.listen(port, options.host, () => {
        const host = options.host.includes(":") ? `[${options.host}]` : options.host;
        const url = `http://${host}:${port}`;
        console.error(
          `${accent("coast gateway")} ${url}${options.dev ? dim("  (dev: no keys)") : ""}`,
        );
        console.error(dim(`  playground   ${url}/`));
        console.error(dim("  POST /v1/chat  POST /v1/chat/completions  POST /v1/route"));
        console.error(dim("  GET  /v1/models  /v1/usage  /v1/me  /healthz  /readyz"));
        if (!options.dev && store.listKeys().length === 0) {
          console.error(
            dim(
              "  no API keys yet: coast admin users add you@example.com && coast admin keys create you@example.com",
            ),
          );
        }
      });

      let stopping = false;
      const stop = async () => {
        if (stopping) return process.exit(1); // second Ctrl-C: quit now
        stopping = true;
        console.error(dim("Shutting down: finishing in-flight requests (Ctrl-C again to force)…"));
        await gateway.shutdown(10_000);
        store.close();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
}
