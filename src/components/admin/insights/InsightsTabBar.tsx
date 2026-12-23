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
      <nav aria-label="Fixer Nation Insights sections" className="mt-5 flex gap-6 overflow-x-auto border-b border-navy/10 dark:border-slate-700">
        {INSIGHTS_TABS.map((t) => {
          const active = router.pathname === t.href;
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={
                active
                  ? "whitespace-nowrap border-b-[3px] border-amber pb-3 text-sm font-bold text-navy no-underline dark:text-white"
                  : "whitespace-nowrap border-b-[3px] border-transparent pb-3 text-sm font-bold text-ink-soft no-underline hover:text-navy dark:text-slate-300 dark:hover:text-white"
              }
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
