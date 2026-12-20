import { createColors } from "picocolors";
import { describe, expect, it } from "vitest";
import { parseInput, suggest } from "./commands.js";
import * as ed from "./editor.js";
import { renderMarkdown } from "./markdown.js";

describe("parseInput", () => {
  it("separates messages, commands and blank input", () => {
    expect(parseInput("   ")).toEqual({ kind: "empty" });
    expect(parseInput(" hello ")).toEqual({ kind: "message", text: "hello" });
    expect(parseInput("/Model ollama/granite4.1:3b")).toEqual({
      kind: "command",
      name: "model",
      arg: "ollama/granite4.1:3b",
    });
  });
});

describe("suggest", () => {
  it("filters commands by prefix and stops once an argument starts", () => {
    expect(suggest("/m").map((c) => c.name)).toEqual(["model"]);
    expect(suggest("/").length).toBeGreaterThan(5);
    expect(suggest("/model x")).toEqual([]);
    expect(suggest("hello")).toEqual([]);
  });
});

describe("editor", () => {
  it("inserts and deletes at the cursor", () => {
    let e = ed.insert(ed.emptyEditor, "helo");
    e = ed.left(e);
    e = ed.insert(e, "l");
    expect(e).toEqual({ value: "hello", cursor: 4 });
    e = ed.backspace(ed.end(e));
    expect(e.value).toBe("hell");
    expect(ed.deleteWordBack(ed.set("git diff ")).value).toBe("git ");
  });

  it("browses history from newest to oldest and back to an empty line", () => {
    const history = ["first", "second"];
    const up = ed.browse(history, -1, -1);
    expect(up).toEqual({ index: 1, value: "second" });
    expect(ed.browse(history, 1, -1)).toEqual({ index: 0, value: "first" });
    expect(ed.browse(history, 0, -1)).toBeUndefined();
    expect(ed.browse(history, 1, 1)).toEqual({ index: -1, value: "" });
  });
});

describe("renderMarkdown", () => {
  const plain = createColors(false);

  it("renders lists, headings, code and quotes as plain text when colour is off", () => {
    const out = renderMarkdown(
      "# Title\n- one\n2) two\n> note\n```ts\nconst x = 1;\n```\nuse `coast` **now**",
      plain,
    );
    expect(out).toBe("Title\n• one\n2. two\n│ note\n  ts\n  const x = 1;\nuse coast now");
  });
});
