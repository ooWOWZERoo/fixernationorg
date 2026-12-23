import { useEffect, useState } from "react";
import { getPublicConfig, openPreferences } from "@/lib/analytics/consent";

/** Footer button that reopens the analytics choice. Hidden while analytics is switched off. */
export function PrivacyChoicesLink({ className = "" }: { className?: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    getPublicConfig().then((c) => alive && setOn(c.enabled)).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  if (!on) return null;
  return (
    <button type="button" onClick={openPreferences} className={className}>
      Privacy choices
    </button>
  );
}
