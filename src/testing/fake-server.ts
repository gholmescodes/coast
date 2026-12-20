import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { StreamEvent } from "../core/types.js";

export type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

export type RecordedRequest = {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
};

/** A local HTTP server for testing adapters offline. Set `handler` per test. */
export class FakeServer {
  handler: Handler = (_req, _body, res) => {
    res.writeHead(500).end();
  };
  requests: RecordedRequest[] = [];
  url = "";
  private server: Server | undefined;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        this.requests.push({
          method: req.method ?? "",
          url: req.url ?? "",
          headers: req.headers,
          body: body ? (JSON.parse(body) as Record<string, unknown>) : {},
        });
        this.handler(req, body, res);
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server?.close();
  }

  get last(): RecordedRequest {
    const last = this.requests.at(-1);
    if (!last) throw new Error("no request received");
    return last;
  }
}

/** Write server-sent events. `named` adds an `event:` line (OpenAI Responses, Anthropic). */
export function sse(res: ServerResponse, events: unknown[], named = false): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    const name = named ? `event: ${(event as { type: string }).type}\n` : "";
    res.write(`${name}data: ${JSON.stringify(event)}\n\n`);
  }
  res.end();
}

export function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

export async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}
