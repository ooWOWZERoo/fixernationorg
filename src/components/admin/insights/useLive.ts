import { useEffect, useRef, useState } from "react";
import type { LiveSummary } from "@/lib/analytics/store";

export type LiveState =
  | { status: "loading" }
  | { status: "unavailable"; reason: "collection_off" | "realtime_off" | "error" }
  | { status: "ready"; data: LiveSummary; updatedAt: Date };

/** Polls the live endpoint about every 15 seconds, and pauses while the tab is hidden. */
export function useLive(intervalMs = 15_000): LiveState {
  const [state, setState] = useState<LiveState>({ status: "loading" });
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const r = await fetch("/api/admin/insights/realtime", { cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (r.ok && j.available) setState({ status: "ready", data: j as LiveSummary, updatedAt: new Date() });
        else setState({ status: "unavailable", reason: j.reason ?? "error" });
      } catch {
        if (alive) setState((s) => (s.status === "ready" ? s : { status: "unavailable", reason: "error" }));
      }
    };
    void load();
    timer.current = setInterval(load, intervalMs);
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      if (timer.current) clearInterval(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs]);

  return state;
}
