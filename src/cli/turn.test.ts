import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { ModelClient } from "../client/model-client.js";
import { CoastError } from "../core/errors.js";
import type { StreamEvent } from "../core/types.js";
import { runTurn } from "./turn.js";

function fakeClient(events: StreamEvent[], failWith?: Error): ModelClient {
  return {
    resolve: () => ({ provider: "fake", model: "m" }),
    models: async () => [],
    async *stream() {
      for (const event of events) yield event;
      if (failWith) throw failWith;
    },
  };
}

function capture(isTTY: boolean) {
  const stream = new PassThrough() as PassThrough & { isTTY?: boolean };
  stream.isTTY = isTTY;
  let data = "";
  stream.on("data", (chunk) => {
    data += chunk;
  });
  return { stream, read: () => data };
}

const EVENTS: StreamEvent[] = [
  { type: "start", id: "1", model: { provider: "fake", model: "served" } },
  { type: "reasoning", text: "hmm" },
  { type: "text", text: "Hello" },
  { type: "text", text: " world" },
  { type: "usage", usage: { inputTokens: 5, outputTokens: 2 } },
  { type: "finish", reason: "stop" },
];

describe("runTurn", () => {
  it("writes only the answer to stdout and metadata to a TTY stderr", async () => {
    const out = capture(false);
    const err = capture(true);
    const result = await runTurn({
      client: fakeClient(EVENTS),
      model: { provider: "fake", model: "m" },
      messages: [],
      out: out.stream,
      err: err.stream,
    });

    expect(out.read()).toBe("Hello world\n");
    expect(err.read()).toContain("hmm");
    expect(err.read()).toContain("fake/served");
    expect(err.read()).toContain("5 in / 2 out");
    expect(result.servedBy.model).toBe("served");
    expect(result.text).toBe("Hello world");
  });

  it("writes nothing extra when stderr is not a terminal", async () => {
    const err = capture(false);
    await runTurn({
      client: fakeClient(EVENTS),
      model: { provider: "fake", model: "m" },
      messages: [],
      out: capture(false).stream,
      err: err.stream,
    });
    expect(err.read()).toBe("");
  });

  it("keeps partial text when cancelled", async () => {
    const result = await runTurn({
      client: fakeClient(EVENTS.slice(0, 3), new CoastError("cancelled", "Cancelled.")),
      model: { provider: "fake", model: "m" },
      messages: [],
      out: capture(false).stream,
      err: capture(false).stream,
    });
    expect(result.cancelled).toBe(true);
    expect(result.text).toBe("Hello");
  });

  it("rethrows other errors", async () => {
    await expect(
      runTurn({
        client: fakeClient([], new CoastError("auth", "no key")),
        model: { provider: "fake", model: "m" },
        messages: [],
        out: capture(false).stream,
        err: capture(false).stream,
      }),
    ).rejects.toThrow("no key");
  });
});
