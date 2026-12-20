import type { Config } from "../config/config.js";
import type { Task } from "./catalog.js";

/**
 * Build the system prompt a model actually receives: the operator's base prompt,
 * then task guidance for what the router decided the request is, then the caller's
 * own system prompt last (most specific wins on conflicts).
 */
export function composeSystem(
  prompts: Config["prompts"],
  task: Task | undefined,
  userSystem: string | undefined,
): string | undefined {
  const parts = [prompts?.base, task ? prompts?.tasks?.[task] : undefined, userSystem]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  return parts.length ? parts.join("\n\n") : undefined;
}
