import type { CSSProperties } from "react";
import {
  type SimpleIcon,
  siAlibabacloud,
  siAnthropic,
  siClaude,
  siDeepseek,
  siDeutschebank,
  siGithub,
  siGoogle,
  siGooglecloud,
  siGooglegemini,
  siHuggingface,
  siLmstudio,
  siLufthansa,
  siMeta,
  siMistralai,
  siNvidia,
  siOllama,
  siOpenrouter,
  siPerplexity,
  siQwen,
  siVercel,
  siX,
} from "simple-icons";

/**
 * Real brand marks from Simple Icons (CC0 artwork). The marks are still their owners'
 * trademarks: use them only in line with each company's brand guidelines.
 */
export const BRANDS = {
  anthropic: siAnthropic,
  claude: siClaude,
  gemini: siGooglegemini,
  google: siGoogle,
  googlecloud: siGooglecloud,
  mistral: siMistralai,
  meta: siMeta,
  deepseek: siDeepseek,
  qwen: siQwen,
  ollama: siOllama,
  openrouter: siOpenrouter,
  huggingface: siHuggingface,
  perplexity: siPerplexity,
  nvidia: siNvidia,
  alibaba: siAlibabacloud,
  lmstudio: siLmstudio,
  x: siX,
  github: siGithub,
  lufthansa: siLufthansa,
  deutschebank: siDeutschebank,
  vercel: siVercel,
} satisfies Record<string, SimpleIcon>;

export type BrandName = keyof typeof BRANDS;

export function Brand({
  name,
  size = 20,
  color,
  brandColor = false,
  style,
}: {
  name: BrandName;
  size?: number;
  /** Explicit fill. Defaults to currentColor. */
  color?: string;
  /** Use the brand's own colour. */
  brandColor?: boolean;
  style?: CSSProperties;
}) {
  const icon = BRANDS[name];
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role="img"
      aria-label={icon.title}
      fill={brandColor ? `#${icon.hex}` : (color ?? "currentColor")}
      style={style}
    >
      <path d={icon.path} />
    </svg>
  );
}

/** A brand's name as Simple Icons spells it. */
export const brandTitle = (name: BrandName) => BRANDS[name].title;
