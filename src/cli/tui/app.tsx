import { homedir } from "node:os";
import { Box, Static, Text, useApp, useInput, useStdout } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelClient } from "../../client/model-client.js";
import { CoastError } from "../../core/errors.js";
import type { FinishReason, Message, ModelRef, Usage } from "../../core/types.js";
import { formatModelRef } from "../../core/types.js";
import { parseInput, SLASH_COMMANDS, suggest } from "./commands.js";
import * as ed from "./editor.js";
import { renderMarkdown } from "./markdown.js";

const ACCENT = "#7fb3ff";
const SPINNER = ["◐", "◓", "◑", "◒"];
const VERBS = ["Thinking", "Charting", "Navigating", "Sailing", "Plotting", "Tacking"];

type Entry =
  | { id: number; kind: "welcome" }
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "assistant"; text: string; meta: string; tone: "ok" | "warn" }
  | { id: number; kind: "notice"; text: string }
  | { id: number; kind: "error"; text: string }
  | { id: number; kind: "help" };

type Live = {
  text: string;
  reasoning: string;
  model: ModelRef;
  route?: string;
  started: number;
};

export type AppProps = {
  client: ModelClient;
  model: ModelRef;
  system?: string;
  version: string;
};

let nextId = 1;
const id = () => nextId++;

export function App(props: AppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const width = Math.max(40, Math.min((stdout as NodeJS.WriteStream).columns ?? 80, 120));

  const [entries, setEntries] = useState<Entry[]>([{ id: id(), kind: "welcome" }]);
  const [staticKey, setStaticKey] = useState(0);
  const [editor, setEditor] = useState<ed.Editor>(ed.emptyEditor);
  const [model, setModel] = useState<ModelRef>(props.model);
  const [system, setSystem] = useState<string | undefined>(props.system);
  const [live, setLive] = useState<Live | undefined>();
  const [tick, setTick] = useState(0);
  const [totals, setTotals] = useState<Usage>({ inputTokens: 0, outputTokens: 0 });
  const [menuIndex, setMenuIndex] = useState(0);
  const [picker, setPicker] = useState<{ items: ModelRef[]; index: number; loading: boolean }>();
  const [exitHint, setExitHint] = useState(false);

  const messages = useRef<Message[]>([]);
  const history = useRef<string[]>([]);
  const historyIndex = useRef(-1);
  const abort = useRef<AbortController | undefined>(undefined);
  const lastCtrlC = useRef(0);
  const verb = useRef(VERBS[0] as string);

  const push = useCallback((entry: Entry) => setEntries((prev) => [...prev, entry]), []);
  const notice = useCallback((text: string) => push({ id: id(), kind: "notice", text }), [push]);

  // Spinner clock while a reply streams.
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setTick((t) => t + 1), 120);
    return () => clearInterval(timer);
  }, [live]);

  const send = useCallback(
    async (text: string) => {
      push({ id: id(), kind: "user", text });
      messages.current.push({ role: "user", content: [{ type: "text", text }] });
      const controller = new AbortController();
      abort.current = controller;
      verb.current = VERBS[Math.floor(Math.random() * VERBS.length)] as string;

      const state: Live = { text: "", reasoning: "", model, started: Date.now() };
      setLive({ ...state });
      // Batch stream chunks into ~30 renders a second.
      let dirty = false;
      const flush = setInterval(() => {
        if (dirty) {
          dirty = false;
          setLive({ ...state });
        }
      }, 33);

      let usage: Usage | undefined;
      let finish: FinishReason | undefined;
      let cancelled = false;
      let failure: string | undefined;
      try {
        const stream = props.client.stream(
          model,
          { messages: messages.current, ...(system ? { system } : {}) },
          controller.signal,
        );
        for await (const event of stream) {
          switch (event.type) {
            case "route":
              state.model = event.model;
              state.route = event.fallbackFrom
                ? `↪ ${event.reasons[0] ?? "failed"}, trying ${formatModelRef(event.model)}`
                : `→ ${formatModelRef(event.model)}${event.reasons[0] ? ` · ${event.reasons[0]}` : ""}`;
              break;
            case "start":
              state.model = event.model;
              break;
            case "reasoning":
              state.reasoning += event.text;
              break;
            case "text":
              state.text += event.text;
              break;
            case "usage":
              usage = event.usage;
              break;
            case "finish":
              finish = event.reason;
              break;
          }
          dirty = true;
        }
      } catch (error) {
        if (error instanceof CoastError && error.class === "cancelled") cancelled = true;
        else failure = error instanceof Error ? error.message : String(error);
      } finally {
        clearInterval(flush);
        abort.current = undefined;
      }

      const elapsed = ((Date.now() - state.started) / 1000).toFixed(1);
      const parts = [formatModelRef(state.model)];
      if (usage) parts.push(`${usage.inputTokens} in / ${usage.outputTokens} out`);
      parts.push(`${elapsed}s`);
      if (cancelled) parts.push("interrupted");
      if (finish === "length") parts.push("cut off at max tokens");
      if (finish === "refusal") parts.push("declined");

      if (state.text) {
        messages.current.push({ role: "assistant", content: [{ type: "text", text: state.text }] });
        push({
          id: id(),
          kind: "assistant",
          text: state.text.trimEnd(),
          meta: parts.join(" · "),
          tone: cancelled || finish === "refusal" || finish === "length" ? "warn" : "ok",
        });
      } else {
        messages.current.pop(); // nothing came back: drop the unanswered message
        if (cancelled) notice("Interrupted.");
      }
      if (failure) push({ id: id(), kind: "error", text: failure });
      if (usage) {
        const u = usage;
        setTotals((t) => ({
          inputTokens: t.inputTokens + u.inputTokens,
          outputTokens: t.outputTokens + u.outputTokens,
        }));
      }
      setLive(undefined);
    },
    [model, system, props.client, push, notice],
  );

  const openPicker = useCallback(async () => {
    setPicker({ items: [model], index: 0, loading: true });
    try {
      const found = await props.client.models(model.provider);
      const items = found.map((m) => m.ref);
      const current = items.findIndex((r) => formatModelRef(r) === formatModelRef(model));
      setPicker({
        items: items.length ? items : [model],
        index: Math.max(0, current),
        loading: false,
      });
    } catch (error) {
      setPicker(undefined);
      push({
        id: id(),
        kind: "error",
        text: `Could not list ${model.provider} models: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }, [model, props.client, push]);

  const run = useCallback(
    (raw: string) => {
      const input = parseInput(raw);
      if (input.kind === "empty") return;
      history.current.push(raw.trim());
      historyIndex.current = -1;
      if (input.kind === "message") {
        void send(input.text);
        return;
      }
      switch (input.name) {
        case "exit":
        case "quit":
          exit();
          return;
        case "help":
          push({ id: id(), kind: "help" });
          return;
        case "new":
          messages.current = [];
          notice("Started a new conversation.");
          return;
        case "clear":
          messages.current = [];
          stdout.write("\x1b[2J\x1b[3J\x1b[H");
          setEntries([{ id: id(), kind: "welcome" }]);
          setStaticKey((k) => k + 1);
          return;
        case "usage":
          notice(`${totals.inputTokens} in / ${totals.outputTokens} out this session`);
          return;
        case "system":
          setSystem(input.arg || undefined);
          notice(input.arg ? "System prompt set." : "System prompt cleared.");
          return;
        case "model":
          if (!input.arg) {
            void openPicker();
            return;
          }
          try {
            const next = props.client.resolve(input.arg);
            setModel(next);
            notice(`Now using ${formatModelRef(next)}. The conversation carries over.`);
          } catch (error) {
            push({
              id: id(),
              kind: "error",
              text: error instanceof Error ? error.message : String(error),
            });
          }
          return;
        default:
          push({ id: id(), kind: "error", text: `Unknown command /${input.name}. Type /help.` });
      }
    },
    [send, exit, push, notice, stdout, totals, openPicker, props.client],
  );

  const menu = live || picker ? [] : suggest(editor.value);

  useInput((input, key) => {
    // Ctrl-C: interrupt a reply, clear the line, or quit on a second press.
    if (key.ctrl && input === "c") {
      if (abort.current) {
        abort.current.abort();
        return;
      }
      if (picker) {
        setPicker(undefined);
        return;
      }
      if (editor.value) {
        setEditor(ed.emptyEditor);
        return;
      }
      const now = Date.now();
      if (now - lastCtrlC.current < 1500) {
        exit();
        return;
      }
      lastCtrlC.current = now;
      setExitHint(true);
      setTimeout(() => setExitHint(false), 1500);
      return;
    }
    if (key.ctrl && input === "d" && !editor.value && !live) {
      exit();
      return;
    }

    if (live) {
      if (key.escape) abort.current?.abort();
      return;
    }

    if (picker) {
      if (key.escape) setPicker(undefined);
      else if (key.upArrow) setPicker({ ...picker, index: Math.max(0, picker.index - 1) });
      else if (key.downArrow)
        setPicker({ ...picker, index: Math.min(picker.items.length - 1, picker.index + 1) });
      else if (key.return && !picker.loading) {
        const chosen = picker.items[picker.index];
        setPicker(undefined);
        if (chosen) {
          setModel(chosen);
          notice(`Now using ${formatModelRef(chosen)}. The conversation carries over.`);
        }
      }
      return;
    }

    if (menu.length > 0) {
      const index = Math.min(menuIndex, menu.length - 1);
      if (key.upArrow) return setMenuIndex(Math.max(0, index - 1));
      if (key.downArrow) return setMenuIndex(Math.min(menu.length - 1, index + 1));
      if (key.tab || (key.return && menu[index] && editor.value !== `/${menu[index].name}`)) {
        const pick = menu[index];
        if (pick) {
          const needsArg = pick.args !== "" && pick.name !== "model";
          if (key.tab || needsArg) {
            setEditor(ed.set(`/${pick.name}${needsArg ? " " : ""}`));
            return;
          }
          setEditor(ed.emptyEditor);
          setMenuIndex(0);
          run(`/${pick.name}`);
          return;
        }
      }
      if (key.escape) return setEditor(ed.emptyEditor);
    }

    if (key.return) {
      // A trailing backslash continues onto a new line.
      if (editor.value.endsWith("\\")) {
        setEditor(ed.insert(ed.backspace(editor), "\n"));
        return;
      }
      const value = editor.value;
      setEditor(ed.emptyEditor);
      setMenuIndex(0);
      run(value);
      return;
    }
    if (key.escape) return setEditor(ed.emptyEditor);
    if (key.upArrow || key.downArrow) {
      const moved = ed.browse(history.current, historyIndex.current, key.upArrow ? -1 : 1);
      if (moved) {
        historyIndex.current = moved.index;
        setEditor(ed.set(moved.value));
      }
      return;
    }
    if (key.leftArrow) return setEditor(ed.left(editor));
    if (key.rightArrow) return setEditor(ed.right(editor));
    if (key.backspace || key.delete) {
      setEditor(key.meta ? ed.deleteWordBack(editor) : ed.backspace(editor));
      return;
    }
    if (key.ctrl && input === "a") return setEditor(ed.home(editor));
    if (key.ctrl && input === "e") return setEditor(ed.end(editor));
    if (key.ctrl && input === "u") return setEditor(ed.emptyEditor);
    if (key.ctrl && input === "w") return setEditor(ed.deleteWordBack(editor));
    if (key.ctrl || key.meta || key.tab) return;
    if (input) {
      setEditor(ed.insert(editor, input));
      setMenuIndex(0);
    }
  });

  const props2 = { model, width, version: props.version };

  return (
    <Box flexDirection="column">
      <Static key={staticKey} items={entries}>
        {(entry) => <EntryView key={entry.id} entry={entry} {...props2} />}
      </Static>

      {live ? <LiveView live={live} tick={tick} verb={verb.current} /> : null}

      {picker ? (
        <ModelPicker picker={picker} />
      ) : (
        <InputBox editor={editor} disabled={Boolean(live)} width={width} />
      )}

      {menu.length > 0 ? (
        <Box flexDirection="column" paddingLeft={2}>
          {menu.map((c, i) => {
            const active = i === Math.min(menuIndex, menu.length - 1);
            return (
              <Box key={c.name}>
                <Box width={22}>
                  <Text {...(active ? { color: ACCENT } : {})} bold={active}>
                    /{c.name} {c.args ? <Text dimColor>{c.args}</Text> : null}
                  </Text>
                </Box>
                <Text dimColor={!active}>{c.help}</Text>
              </Box>
            );
          })}
        </Box>
      ) : (
        <StatusBar
          model={model}
          totals={totals}
          streaming={Boolean(live)}
          exitHint={exitHint}
          system={Boolean(system)}
          width={width}
        />
      )}
    </Box>
  );
}

function EntryView({
  entry,
  model,
  width,
  version,
}: {
  entry: Entry;
  model: ModelRef;
  width: number;
  version: string;
}) {
  switch (entry.kind) {
    case "welcome":
      return <Welcome model={model} width={width} version={version} />;
    case "user":
      return (
        <Box marginTop={1} paddingX={1}>
          <Text color={ACCENT}>› </Text>
          <Text>{entry.text}</Text>
        </Box>
      );
    case "assistant":
      return (
        <Box flexDirection="column" marginTop={1} paddingX={1}>
          <Box>
            <Text color={ACCENT}>⏺ </Text>
            <Box flexDirection="column" flexShrink={1}>
              <Text>{renderMarkdown(entry.text)}</Text>
            </Box>
          </Box>
          <Box paddingLeft={2}>
            <Text dimColor {...(entry.tone === "warn" ? { color: "yellow" } : {})}>
              {entry.meta}
            </Text>
          </Box>
        </Box>
      );
    case "notice":
      return (
        <Box marginTop={1} paddingX={1}>
          <Text dimColor>⎿ {entry.text}</Text>
        </Box>
      );
    case "error":
      return (
        <Box marginTop={1} paddingX={1}>
          <Text color="red">✗ </Text>
          <Text>{entry.text}</Text>
        </Box>
      );
    case "help":
      return <Help />;
  }
}

function Welcome({ model, width, version }: { model: ModelRef; width: number; version: string }) {
  const cwd = process.cwd().replace(homedir(), "~");
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={ACCENT}
      paddingX={2}
      paddingY={0}
      width={Math.min(width, 72)}
    >
      <Box>
        <Text color={ACCENT}>⛵ </Text>
        <Text bold>Welcome to </Text>
        <Text bold color={ACCENT}>
          coast
        </Text>
        <Text italic dimColor>
          {" "}
          cli
        </Text>
        <Text dimColor> v{version}</Text>
      </Box>
      <Text> </Text>
      <Text dimColor>Every model, one command. /help for commands, /model to switch.</Text>
      <Text> </Text>
      <Text>
        <Text dimColor>model </Text>
        {formatModelRef(model)}
      </Text>
      <Text>
        <Text dimColor>cwd </Text>
        {cwd}
      </Text>
    </Box>
  );
}

function Help() {
  return (
    <Box flexDirection="column" marginTop={1} paddingX={1}>
      <Text bold>Commands</Text>
      {SLASH_COMMANDS.map((c) => (
        <Box key={c.name}>
          <Box width={26}>
            <Text color={ACCENT}>
              /{c.name} <Text dimColor>{c.args}</Text>
            </Text>
          </Box>
          <Text dimColor>{c.help}</Text>
        </Box>
      ))}
      <Text> </Text>
      <Text bold>Keys</Text>
      <Text dimColor>
        enter send · \ then enter for a new line · ↑↓ history · tab complete · esc interrupt ·
        ctrl-c twice to quit
      </Text>
    </Box>
  );
}

function LiveView({ live, tick, verb }: { live: Live; tick: number; verb: string }) {
  const seconds = Math.floor((Date.now() - live.started) / 1000);
  const thinking = live.reasoning.replace(/\s+/g, " ").trim();
  return (
    <Box flexDirection="column" marginTop={1} paddingX={1}>
      {live.route ? <Text dimColor>{live.route}</Text> : null}
      {live.text ? (
        <Box>
          <Text color={ACCENT}>⏺ </Text>
          <Box flexDirection="column" flexShrink={1}>
            <Text>{renderMarkdown(live.text)}</Text>
          </Box>
        </Box>
      ) : thinking ? (
        <Box paddingLeft={2}>
          <Text dimColor italic wrap="truncate-start">
            {thinking.slice(-160)}
          </Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color={ACCENT}>{SPINNER[tick % SPINNER.length]} </Text>
        <Text color={ACCENT}>{verb}…</Text>
        <Text dimColor>
          {" "}
          ({seconds}s · {formatModelRef(live.model)} · esc to interrupt)
        </Text>
      </Box>
    </Box>
  );
}

function InputBox({
  editor,
  disabled,
  width,
}: {
  editor: ed.Editor;
  disabled: boolean;
  width: number;
}) {
  const before = editor.value.slice(0, editor.cursor);
  const at = editor.value.slice(editor.cursor, editor.cursor + 1);
  const after = editor.value.slice(editor.cursor + 1);
  return (
    <Box
      marginTop={1}
      borderStyle="round"
      borderColor={disabled ? "gray" : ACCENT}
      borderDimColor={disabled}
      paddingX={1}
      width={width}
    >
      <Text color={ACCENT}>› </Text>
      {editor.value === "" ? (
        <Text>
          <Text inverse> </Text>
          <Text dimColor>{disabled ? "" : "Ask anything, or type / for commands"}</Text>
        </Text>
      ) : (
        <Text>
          {before}
          <Text inverse>{at === "" || at === "\n" ? " " : at}</Text>
          {at === "\n" ? "\n" : ""}
          {after}
        </Text>
      )}
    </Box>
  );
}

function ModelPicker({
  picker,
}: {
  picker: { items: ModelRef[]; index: number; loading: boolean };
}) {
  const start = Math.max(0, Math.min(picker.index - 4, picker.items.length - 9));
  const shown = picker.items.slice(start, start + 9);
  return (
    <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor={ACCENT} paddingX={1}>
      <Text bold>Choose a model</Text>
      {picker.loading ? <Text dimColor>Loading models…</Text> : null}
      {shown.map((ref, i) => {
        const active = start + i === picker.index;
        return (
          <Text key={formatModelRef(ref)} {...(active ? { color: ACCENT } : {})}>
            {active ? "❯ " : "  "}
            {formatModelRef(ref)}
          </Text>
        );
      })}
      <Text dimColor>↑↓ to move · enter to choose · esc to cancel</Text>
    </Box>
  );
}

function StatusBar({
  model,
  totals,
  streaming,
  exitHint,
  system,
  width,
}: {
  model: ModelRef;
  totals: Usage;
  streaming: boolean;
  exitHint: boolean;
  system: boolean;
  width: number;
}) {
  const left = exitHint
    ? "Press Ctrl-C again to exit"
    : streaming
      ? "esc to interrupt"
      : "/ for commands · ↑ for history";
  const tokens = totals.inputTokens + totals.outputTokens;
  return (
    <Box paddingX={2} width={width} justifyContent="space-between">
      <Text wrap="truncate" dimColor {...(exitHint ? { color: "yellow" } : {})}>
        {left}
      </Text>
      <Text wrap="truncate" dimColor>
        {system ? "system prompt · " : ""}
        {formatModelRef(model)}
        {tokens ? ` · ${tokens.toLocaleString()} tokens` : ""}
      </Text>
    </Box>
  );
}
