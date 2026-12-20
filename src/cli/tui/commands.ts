/** Slash commands the chat UI understands, with what the menu shows for each. */
export const SLASH_COMMANDS = [
  { name: "model", args: "[provider/model]", help: "switch model, or pick from a list" },
  { name: "new", args: "", help: "start a new conversation" },
  { name: "system", args: "[text]", help: "set or clear the system prompt" },
  { name: "usage", args: "", help: "tokens used this session" },
  { name: "clear", args: "", help: "clear the screen and start fresh" },
  { name: "help", args: "", help: "show commands and keys" },
  { name: "exit", args: "", help: "quit coast" },
] as const;

export type SlashName = (typeof SLASH_COMMANDS)[number]["name"];

export type ParsedInput =
  | { kind: "empty" }
  | { kind: "message"; text: string }
  | { kind: "command"; name: string; arg: string };

export function parseInput(raw: string): ParsedInput {
  const text = raw.trim();
  if (!text) return { kind: "empty" };
  if (!text.startsWith("/")) return { kind: "message", text };
  const [name = "", ...rest] = text.slice(1).split(/\s+/);
  return { kind: "command", name: name.toLowerCase(), arg: rest.join(" ") };
}

/** Commands matching what has been typed so far, for the menu under the input box. */
export function suggest(raw: string): (typeof SLASH_COMMANDS)[number][] {
  if (!raw.startsWith("/") || /\s/.test(raw)) return [];
  const typed = raw.slice(1).toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(typed));
}
