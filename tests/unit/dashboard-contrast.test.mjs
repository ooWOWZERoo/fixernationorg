// Run: node --test tests/unit/dashboard-contrast.test.mjs
// WCAG contrast for the colour pairs the dashboard parts use, in light and dark.
// Hex values are Tailwind's default palette plus the project's navy/amber.
import { test } from "node:test";
import assert from "node:assert/strict";

function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) =>
    v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [name, text, background, minimum ratio]: 4.5 for normal text, 3 for large.
const PAIRS = [
  ["light chip action", "#991b1b", "#fef2f2", 4.5],
  ["light chip watch", "#78350f", "#fffbeb", 4.5],
  ["light chip ok", "#166534", "#f0fdf4", 4.5],
  ["light chip neutral", "#334155", "#f1f5f9", 4.5],
  ["light muted label", "#64748b", "#ffffff", 4.5],
  ["light body", "#1e293b", "#ffffff", 4.5],
  ["light link", "#1F3A54", "#ffffff", 4.5],
  ["light stat number (large)", "#0f172a", "#ffffff", 3],
  ["hero eyebrow on navy", "#F2A93C", "#1F3A54", 4.5],
  ["hero body on navy", "#e2e8f0", "#1F3A54", 4.5],
  ["hero number on navy (large)", "#ffffff", "#1F3A54", 3],
  ["hero button", "#142838", "#F2A93C", 4.5],
  // My Journey Home (light only)
  ["home eyebrow navy on white", "#1F3A54", "#ffffff", 4.5],
  ["home body ink on white", "#23262B", "#ffffff", 4.5],
  ["home soft ink on white", "#5C6470", "#ffffff", 4.5],
  ["home soft ink on cream", "#5C6470", "#FAF9F6", 4.5],
  ["home white text on navy hero", "#ffffff", "#1F3A54", 4.5],
  ["home link on white", "#1F3A54", "#ffffff", 4.5],
  ["home hero primary button", "#142838", "#F2A93C", 4.5],
  ["home purple badge", "#6b21a8", "#f3e8ff", 4.5],
  ["home blue badge", "#1e40af", "#dbeafe", 4.5],
  ["home orange badge", "#9a3412", "#ffedd5", 4.5],
  ["home green badge", "#166534", "#dcfce7", 4.5],
  // Account settings (light only)
  ["settings success message", "#15803d", "#ffffff", 4.5],
  ["settings error message", "#b91c1c", "#ffffff", 4.5],
  ["settings related links on cream panel", "#1F3A54", "#EDEAE3", 4.5],
  ["footer credo amber on Nation blue", "#F2A93C", "#053DA3", 4.5],
  ["footer small print white 80% on Nation blue (blended)", "#CDD8ED", "#053DA3", 4.5],
  ["account nav label ink-soft on cream", "#5C6470", "#FAF9F6", 4.5],
  // Affiliate / ambassador / provider account pages
  ["promo code on navy tile (white on navy+10% white)", "#ffffff", "#354e65", 4.5],
  ["promo helper text on navy tile", "#e2e8f0", "#354e65", 4.5],
  ["copy button text on amber", "#142838", "#F2A93C", 4.5],
  ["pending note ink on white", "#23262B", "#ffffff", 4.5],
  ["admin sidebar group label white/70 on navy", "#b9c4cc", "#1F3A54", 4.5],
  ["dark chip action", "#fecaca", "#450a0a", 4.5],
  ["dark chip watch", "#fde68a", "#451a03", 4.5],
  ["dark chip ok", "#bbf7d0", "#052e16", 4.5],
  ["dark chip neutral", "#e2e8f0", "#334155", 4.5],
  ["dark muted label", "#94a3b8", "#1e293b", 4.5],
  ["dark secondary text", "#cbd5e1", "#1e293b", 4.5],
  ["dark body", "#f1f5f9", "#1e293b", 4.5],
  ["dark link", "#7dd3fc", "#1e293b", 4.5],
  ["dark page secondary text", "#cbd5e1", "#0f172a", 4.5],
  ["dark hero on navy-dark", "#e2e8f0", "#142838", 4.5],
  // Billing and My Fixer Plan (light only)
  ["billing detail label slate-600 on white", "#475569", "#ffffff", 4.5],
  ["billing detail value slate-900 on white", "#0f172a", "#ffffff", 4.5],
  ["billing success banner emerald-900 on emerald-50", "#064e3b", "#ecfdf5", 4.5],
  ["billing helper ink-soft on cream page", "#5C6470", "#FAF9F6", 4.5],
  ["plan hero line slate-200 on navy", "#e2e8f0", "#1F3A54", 4.5],
  ["plan done item title ink-soft on cream panel", "#5C6470", "#EDEAE3", 4.5],
  ["plan done label ink-soft on cream page", "#5C6470", "#FAF9F6", 4.5],
  ["plan dialog error red-700 on white", "#b91c1c", "#ffffff", 4.5],
  // Account navigation (light only)
  ["nav selected section white on navy", "#ffffff", "#1F3A54", 4.5],
  ["nav unselected section ink-soft on tinted pill", "#5C6470", "#EFEFEE", 4.5],
  ["nav active chip navy on white", "#1F3A54", "#ffffff", 4.5],
  ["nav inactive chip ink-soft on white", "#5C6470", "#ffffff", 4.5],
  ["nav active chip border navy on cream (graphic)", "#1F3A54", "#FAF9F6", 3],
  ["settings notifications-blocked text red-700 on white", "#b91c1c", "#ffffff", 4.5],
  // Admin Users list
  ["users message green-700 on white", "#15803d", "#ffffff", 4.5],
  ["users message red-700 on white", "#b91c1c", "#ffffff", 4.5],
  ["users status line slate-600 on white", "#475569", "#ffffff", 4.5],
  ["users tile hint slate-600 on white", "#475569", "#ffffff", 4.5],
  ["users dark message green-400 on slate-800", "#4ade80", "#1e293b", 4.5],
  ["users dark message red-400 on slate-800", "#f87171", "#1e293b", 4.5],
  ["users dark status line slate-300 on slate-900", "#cbd5e1", "#0f172a", 4.5],
  ["users selected tile ring navy on white (graphic)", "#1F3A54", "#ffffff", 3],
  ["users selected tile ring sky-300 on slate-800 (graphic)", "#7dd3fc", "#1e293b", 3],
  // Command palette (admin Cmd+K), light and dark
  ["palette title on white", "#0f172a", "#ffffff", 4.5],
  ["palette secondary slate-600 on white", "#475569", "#ffffff", 4.5],
  ["palette placeholder slate-500 on white", "#64748b", "#ffffff", 4.5],
  ["palette section label slate-600 on white", "#475569", "#ffffff", 4.5],
  ["palette active title on sky-100", "#0f172a", "#e0f2fe", 4.5],
  ["palette active secondary slate-700 on sky-100", "#334155", "#e0f2fe", 4.5],
  ["palette pinned star amber-800 on white", "#92400e", "#ffffff", 4.5],
  ["palette pinned star amber-800 on sky-100", "#92400e", "#e0f2fe", 4.5],
  ["palette footer text slate-600 on slate-50", "#475569", "#f8fafc", 4.5],
  ["palette pin button sky-800 on slate-50", "#075985", "#f8fafc", 4.5],
  ["palette close button slate-800 on slate-50", "#1e293b", "#f8fafc", 4.5],
  ["palette pin button sky-800 on slate-200 hover", "#075985", "#e2e8f0", 4.5],
  ["dark palette title on slate-800", "#f1f5f9", "#1e293b", 4.5],
  ["dark palette secondary slate-300 on slate-800", "#cbd5e1", "#1e293b", 4.5],
  ["dark palette placeholder slate-400 on slate-800", "#94a3b8", "#1e293b", 4.5],
  ["dark palette active title on slate-700", "#ffffff", "#334155", 4.5],
  ["dark palette active secondary slate-200 on slate-700", "#e2e8f0", "#334155", 4.5],
  ["dark palette pinned star amber-300 on slate-800", "#fcd34d", "#1e293b", 4.5],
  ["dark palette pinned star amber-300 on slate-700", "#fcd34d", "#334155", 4.5],
  ["dark palette footer text slate-300 on slate-900", "#cbd5e1", "#0f172a", 4.5],
  ["dark palette pin button sky-300 on slate-900", "#7dd3fc", "#0f172a", 4.5],
  ["dark palette pin button sky-300 on slate-700 hover", "#7dd3fc", "#334155", 4.5],
  ["dark palette close button slate-100 on slate-900", "#f1f5f9", "#0f172a", 4.5],
  ["sidebar search button white on navy plus 10% white", "#ffffff", "#354e65", 4.5],
  ["sidebar search button white on navy plus 15% white hover", "#ffffff", "#42586d", 4.5],
  ["sidebar search shortcut hint white on navy plus 25% white", "#ffffff", "#5a6d80", 4.5],
];

for (const [name, fg, bg, min] of PAIRS) {
  test(`contrast: ${name}`, () => {
    const r = ratio(fg, bg);
    assert.ok(r >= min, `${name} is ${r.toFixed(2)}:1, needs ${min}:1`);
  });
}

test("the old amber-dark eyebrow on white is rejected", () => {
  assert.ok(ratio("#D98F1F", "#ffffff") < 4.5);
});

test("the old white/40 sidebar label on navy is rejected", () => {
  assert.ok(ratio("#707d89", "#1F3A54") < 4.5);
});

test("the checker can fail: slate-400 on white is rejected", () => {
  assert.ok(ratio("#94a3b8", "#ffffff") < 4.5);
});

test("the old plan pending chip (amber-dark on amber/15) is rejected", () => {
  // amber/15 over white is about #FDF6EB
  assert.ok(ratio("#D98F1F", "#FDF6EB") < 4.5);
});

test("the old notifications-blocked text (red-500 on white) is rejected", () => {
  assert.ok(ratio("#ef4444", "#ffffff") < 4.5);
});
