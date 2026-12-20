import { useEffect, useState } from "react";

// Counts up from 0 on first show. Under reduced motion it just shows the value.
// Screen readers get the final number straight away from a visually hidden copy.
export function AnimatedNumber({ value, className }: { value: number; className?: string }) {
  const [shown, setShown] = useState(0);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || value === 0) {
      setShown(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const duration = 700;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      setShown(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return (
    <span className={`tabular-nums ${className ?? ""}`}>
      <span className="sr-only">{value.toLocaleString()}</span>
      <span aria-hidden="true">{shown.toLocaleString()}</span>
    </span>
  );
}
