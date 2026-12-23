import Link from "next/link";
import { useRouter } from "next/router";
import { INSIGHTS_TABS } from "@/lib/analytics/nav";

export function InsightsHeader({ title, intro }: { title: string; intro: string }) {
  const router = useRouter();
  return (
    <div className="mb-6">
      <p className="mb-2 text-xs font-bold uppercase tracking-widest text-amber-dark dark:text-amber">Fixer Nation Insights</p>
      <h1 className="font-display text-3xl font-normal text-navy dark:text-white sm:text-4xl">{title}</h1>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-ink-soft dark:text-slate-300 sm:text-base">{intro}</p>
      <nav aria-label="Fixer Nation Insights sections" className="mt-5 flex flex-wrap gap-2">
        {INSIGHTS_TABS.map((t) => {
          const active = router.pathname === t.href;
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={[
                "whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-bold no-underline transition-colors",
                active
                  ? "bg-navy text-white dark:bg-sky-700"
                  : "bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600",
              ].join(" ")}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
