import pc from "picocolors";

const BLUE = [40, 125, 235] as const; // Coast blue #287DEB

function supportsTrueColor(): boolean {
  const ct = process.env.COLORTERM;
  return ct === "truecolor" || ct === "24bit";
}

/** Coast's single accent colour. Falls back to the terminal's blue, and to plain text with NO_COLOR. */
export function accent(text: string): string {
  if (!pc.isColorSupported) return text;
  if (supportsTrueColor()) return `\x1b[38;2;${BLUE.join(";")}m${text}\x1b[39m`;
  return pc.blue(text);
}

export const dim = pc.dim;
export const bold = pc.bold;
export const red = pc.red;
export const green = pc.green;

export function errorLine(message: string): string {
  return `${red("error")} ${message}`;
}
