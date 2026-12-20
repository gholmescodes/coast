import type { CSSProperties } from "react";
import { Brand, type BrandName } from "./brand";

/** Pastel pairs for the model tiles. */
export const TONES = {
  sky: ["#d6e8ff", "#8fbaff"],
  lilac: ["#e6dcff", "#a98cff"],
  mint: ["#d9f6ec", "#7fd4bb"],
  peach: ["#ffe6d6", "#ffab85"],
  rose: ["#ffdde6", "#ff93b0"],
  butter: ["#fff3c9", "#ffd36b"],
  sage: ["#e4f0d6", "#a5cc7f"],
  sand: ["#f1e6da", "#cfae8c"],
} as const;

export type Tone = keyof typeof TONES;

/** Simple original glyphs, one per tile, in place of portraits. */
const GLYPHS = {
  spark: (
    <path
      d="M12 2v20M2 12h20M5 5l14 14M19 5L5 19"
      stroke="#1a1a1a"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
  ),
  half: (
    <>
      <circle cx="12" cy="12" r="9" stroke="#1a1a1a" strokeWidth="2.2" fill="none" />
      <path d="M12 3a9 9 0 0 1 0 18z" fill="#1a1a1a" />
    </>
  ),
  diamond: <path d="M12 2l9 10-9 10-9-10z" fill="#1a1a1a" />,
  dot: <circle cx="12" cy="12" r="7" fill="#1a1a1a" />,
  tri: <path d="M12 3l10 18H2z" fill="#1a1a1a" />,
  star: <path d="M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z" fill="#1a1a1a" />,
  ring: (
    <>
      <circle cx="12" cy="12" r="9" stroke="#1a1a1a" strokeWidth="2.2" fill="none" />
      <circle cx="12" cy="12" r="3.5" fill="#1a1a1a" />
    </>
  ),
  hex: <path d="M12 2l8.7 5v10L12 22l-8.7-5V7z" fill="#1a1a1a" />,
  wave: (
    <path
      d="M2 14c3-4 6-4 9 0s6 4 11-1"
      stroke="#1a1a1a"
      strokeWidth="2.4"
      strokeLinecap="round"
      fill="none"
    />
  ),
  bars: (
    <path d="M5 20V10M12 20V4M19 20v-7" stroke="#1a1a1a" strokeWidth="2.6" strokeLinecap="round" />
  ),
} as const;

export type Glyph = keyof typeof GLYPHS;

export function Tile({
  tone,
  glyph,
  brand,
  size = 56,
  label,
  style,
  className = "",
}: {
  tone: Tone;
  glyph?: Glyph;
  /** A real brand mark, drawn dark on the pastel tile. Takes the place of the glyph. */
  brand?: BrandName;
  size?: number;
  label?: string;
  style?: CSSProperties;
  className?: string;
}) {
  const [t1, t2] = TONES[tone];
  return (
    <span
      className={`tile ${className}`}
      style={{ "--s": `${size}px`, "--t1": t1, "--t2": t2, ...style } as CSSProperties}
      aria-hidden="true"
    >
      {brand ? (
        <Brand name={brand} size={Math.round(size * 0.46)} color="#1a1a1a" />
      ) : (
        <svg viewBox="0 0 24 24" fill="none">
          {GLYPHS[glyph ?? "dot"]}
        </svg>
      )}
      {label ? <small>{label}</small> : null}
    </span>
  );
}
