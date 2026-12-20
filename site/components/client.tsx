"use client";

import { useEffect, useRef, useState } from "react";

/** Fixed nav that fades in a background once the page scrolls. */
export function NavShell({ children }: { children: React.ReactNode }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return <header className={`nav${scrolled ? " scrolled" : ""}`}>{children}</header>;
}

/** Fades children up the first time they scroll into view. */
export function Reveal({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setShown(true);
          io.disconnect();
        }
      },
      { threshold: 0.15 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`reveal${shown ? " in" : ""} ${className}`}>
      {children}
    </div>
  );
}

/** A paragraph whose words light up one by one as it scrolls through the viewport. */
export function ScrollLit({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const words = text.split(" ");
  const [lit, setLit] = useState(0);
  useEffect(() => {
    const onScroll = () => {
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 0 when the paragraph's top reaches 80% of the viewport, 1 when its bottom passes 50%.
      const progress = (vh * 0.8 - rect.top) / (rect.height + vh * 0.3);
      setLit(Math.round(Math.min(1, Math.max(0, progress)) * words.length));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [words.length]);
  return (
    <p ref={ref} aria-label={text}>
      {words.map((word, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: words are static
        <span key={i} className={i < lit ? "lit" : ""} aria-hidden="true">
          {word}{" "}
        </span>
      ))}
    </p>
  );
}

type Line = { kind: "cmd" | "d" | "out" | "g"; text: string };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A terminal that types out a script when it scrolls into view, then loops. */
export function TypedTerminal({ script }: { script: Line[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  useEffect(() => {
    let alive = true;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setLines(script);
      return;
    }
    const run = async () => {
      while (alive) {
        setLines([]);
        for (const line of script) {
          if (!alive) return;
          if (line.kind === "cmd") {
            for (let i = 1; i <= line.text.length && alive; i++) {
              const partial = { ...line, text: line.text.slice(0, i) };
              setLines((prev) => (i === 1 ? [...prev, partial] : [...prev.slice(0, -1), partial]));
              await wait(34);
            }
            await wait(400);
          } else {
            setLines((prev) => [...prev, line]);
            await wait(line.kind === "out" ? 220 : 420);
          }
        }
        await wait(5000);
      }
    };
    const io = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        io.disconnect();
        run();
      }
    });
    if (ref.current) io.observe(ref.current);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [script]);

  return (
    <div className="term" ref={ref}>
      {lines.map((line, i) =>
        line.kind === "cmd" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines are append-only
          <div key={i}>
            <span className="p">$</span> {line.text}
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines are append-only
          <div key={i} className={line.kind === "out" ? "" : line.kind}>
            {line.text}
          </div>
        ),
      )}
      <div>
        <span className="p">$</span> <span className="caret" />
      </div>
    </div>
  );
}
