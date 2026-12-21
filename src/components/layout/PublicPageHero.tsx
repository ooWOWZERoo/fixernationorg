import type { ReactNode } from "react";

/** Presentation only: page data, access checks and actions stay with the route. */
export function PublicPageHero({
  label, title, description, contained = false, children,
}: {
  label: string;
  title: string;
  description: string;
  contained?: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      data-v62-public-hero
      className={["bg-gradient-to-br from-navy-dark via-navy to-[#34574c] text-white",
        contained ? "mb-10 rounded-2xl px-6 py-10 sm:px-10 sm:py-14" : "px-4 py-14 sm:px-6 sm:py-20 lg:px-8 xl:px-10",
      ].join(" ")}
    >
      <div className="mx-auto max-w-3xl text-center">
        <p className="mb-4 text-xs font-extrabold uppercase tracking-[0.16em] text-amber">{label}</p>
        <h1 className="font-display text-4xl font-normal leading-[1.12] tracking-normal text-white sm:text-5xl">{title}</h1>
        <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-white/85 sm:text-lg">{description}</p>
        {children && <div className="mt-6 flex flex-wrap justify-center gap-3">{children}</div>}
      </div>
    </section>
  );
}
