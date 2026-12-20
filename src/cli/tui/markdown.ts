import pc from "picocolors";

type Colors = Omit<typeof pc, "createColors">;

/**
 * A small Markdown-to-ANSI renderer for model replies: headings, bold, italics, inline code,
 * fenced code blocks, lists and quotes. Anything else passes through untouched.
 */
export function renderMarkdown(source: string, colors: Colors = pc): string {
  const out: string[] = [];
  let inFence = false;

  for (const line of source.split("\n")) {
    const fence = line.match(/^\s*```(\S*)/);
    if (fence) {
      inFence = !inFence;
      if (inFence && fence[1]) out.push(colors.dim(`  ${fence[1]}`));
      continue;
    }
    if (inFence) {
      out.push(`  ${colors.cyan(line)}`);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      out.push(colors.bold(inline(heading[2] ?? "", colors)));
      continue;
    }
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      out.push(`${bullet[1]}${colors.dim("•")} ${inline(bullet[2] ?? "", colors)}`);
      continue;
    }
    const numbered = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      out.push(
        `${numbered[1]}${colors.dim(`${numbered[2]}.`)} ${inline(numbered[3] ?? "", colors)}`,
      );
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      out.push(`${colors.dim("│")} ${colors.italic(inline(quote[1] ?? "", colors))}`);
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push(colors.dim("─".repeat(32)));
      continue;
    }
    out.push(inline(line, colors));
  }
  return out.join("\n");
}

function inline(text: string, colors: Colors): string {
  return text
    .replace(/`([^`]+)`/g, (_, code: string) => colors.cyan(code))
    .replace(/\*\*([^*]+)\*\*/g, (_, bold: string) => colors.bold(bold))
    .replace(
      /(^|[^*])\*([^*\s][^*]*)\*/g,
      (_, pre: string, it: string) => `${pre}${colors.italic(it)}`,
    );
}
