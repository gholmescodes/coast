/** The input line: text plus a cursor. Pure functions so the key handling is easy to test. */
export type Editor = { value: string; cursor: number };

export const emptyEditor: Editor = { value: "", cursor: 0 };

export function insert(e: Editor, text: string): Editor {
  const clean = text.replace(/\r\n?/g, "\n");
  return {
    value: e.value.slice(0, e.cursor) + clean + e.value.slice(e.cursor),
    cursor: e.cursor + clean.length,
  };
}

export function backspace(e: Editor): Editor {
  if (e.cursor === 0) return e;
  return { value: e.value.slice(0, e.cursor - 1) + e.value.slice(e.cursor), cursor: e.cursor - 1 };
}

export function deleteWordBack(e: Editor): Editor {
  const before = e.value.slice(0, e.cursor).replace(/\S+\s*$|\s+$/, "");
  return { value: before + e.value.slice(e.cursor), cursor: before.length };
}

export const left = (e: Editor): Editor => ({ ...e, cursor: Math.max(0, e.cursor - 1) });
export const right = (e: Editor): Editor => ({
  ...e,
  cursor: Math.min(e.value.length, e.cursor + 1),
});
export const home = (e: Editor): Editor => ({ ...e, cursor: 0 });
export const end = (e: Editor): Editor => ({ ...e, cursor: e.value.length });
export const set = (value: string): Editor => ({ value, cursor: value.length });

/** Up/down through previously sent lines. `index` is -1 when not browsing history. */
export function browse(
  history: string[],
  index: number,
  direction: -1 | 1,
): { index: number; value: string } | undefined {
  if (history.length === 0) return undefined;
  const next = index === -1 ? (direction === -1 ? history.length - 1 : -1) : index + direction;
  if (next < 0 && direction === -1) return undefined;
  if (next >= history.length || next < 0) return { index: -1, value: "" };
  return { index: next, value: history[next] ?? "" };
}
