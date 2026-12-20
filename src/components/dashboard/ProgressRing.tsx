import { useEffect, useState } from "react";

// A ring that sweeps to value/total. The text label is the real information;
// the ring is a picture of it, so it is exposed as one labelled image.
export function ProgressRing({
  value,
  total,
  label,
  size = 120,
}: {
  value: number;
  total: number;
  label: string;
  size?: number;
}) {
  const [fill, setFill] = useState(0);
  const stroke = 10;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const target = total > 0 ? Math.min(1, value / total) : 0;

  useEffect(() => {
    const id = requestAnimationFrame(() => setFill(target));
    return () => cancelAnimationFrame(id);
  }, [target]);

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`${value} of ${total} ${label}`}
          className="-rotate-90"
        >
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-white/20" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - fill)}
            className="text-amber motion-safe:transition-[stroke-dashoffset] motion-safe:duration-700"
          />
        </svg>
        <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center font-display text-2xl text-white">
          {value}/{total}
        </span>
      </div>
      <span className="max-w-[10rem] text-center text-xs font-semibold text-slate-200">{label}</span>
    </div>
  );
}
