/** Coast logo: a sail mark plus a lowercase serif wordmark, in the spirit of Hark's. */
export function Logo({ tag = "cli" }: { tag?: string }) {
  return (
    <a href="/" className="logo" aria-label="Coast home">
      {/* biome-ignore lint/performance/noImgElement: tiny static SVG */}
      <img src="/logo-mark.svg" alt="" />
      <span className="wordmark">coast{tag ? <em>{tag}</em> : null}</span>
    </a>
  );
}
