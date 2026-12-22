import Head from "next/head";
import Link from "next/link";
import Image from "next/image";
import { SiteLayout } from "@/components/layout/SiteLayout";
import type { NextPageWithLayout } from "@/types/next";

const BOOKS = [
  { title: "Kill the Bully", cover: "/images/cover-kill-the-bully.png", href: "/books" },
  { title: "Your Past Doesn't Define You", cover: "/images/cover-your-past.png", href: "/books" },
  { title: "Think with 5 Brains", cover: "/images/cover-5-brains.png", href: "/books" },
  { title: "How to Lie & Get Away With It", cover: "/images/cover-how-to-lie.png", href: "/books" },
];
const AboutPage: NextPageWithLayout = () => (
  <>
    <Head><title>Meet the Author | Fixer Nation</title><meta name="description" content="Discover the Fixer within you. A personal message from Anthony J. Placito, author and founder of Fixer Nation." /></Head>
    <section className="bg-navy-dark px-5 py-14 sm:px-8 lg:py-20">
      <div className="mx-auto max-w-6xl">
        <p className="text-xs font-bold uppercase tracking-widest text-amber">Meet the Author · Positivity · Health · Wellness</p>
        <h1 className="mt-4 max-w-4xl font-display text-4xl font-normal text-white sm:text-6xl">Discover the Fixer Within You.</h1>
        <p className="mt-4 max-w-2xl text-lg text-white/80">A personal message from Anthony J. Placito, Author and Founder of Fixer Nation.</p>
        <p className="mt-4 text-xl font-bold text-amber">You Are the Fixer. Believe in yourself.</p>
      </div>
    </section>
    <section className="mx-auto grid max-w-6xl gap-10 px-5 py-12 sm:px-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
      <aside className="min-w-0 self-start">
        <figure className="overflow-hidden rounded-xl bg-white shadow-sm">
          <Image src="/images/anthony-v62.jpg" alt="Anthony J. Placito, author and founder" width={1122} height={1274} className="h-auto w-full" priority />
          <figcaption className="p-4 text-center text-sm font-bold text-navy">Anthony J. Placito · Author and Founder</figcaption>
        </figure>
        <p className="mt-5 text-base leading-relaxed text-ink-soft">Anthony shares real-life experience, psychological insight and strategic thinking to help people build confidence, develop resilience and find their answers.</p>
        <div className="mt-5 flex flex-wrap gap-3"><Link href="/books" className="rounded-lg bg-amber px-5 py-3 text-sm font-bold text-navy-dark">Explore Books</Link><Link href="/ask-the-fixer" className="rounded-lg border border-navy px-5 py-3 text-sm font-bold text-navy">Ask The Fixer</Link></div>
        <div className="mt-6 grid grid-cols-3 gap-3 text-center text-xs text-ink-soft"><div><b className="block text-2xl text-navy">4</b>Books Published</div><div><b className="block text-2xl text-navy">1</b>Fixer Nation Credo</div><div><b className="block text-2xl text-navy">PHW</b>Positivity · Health · Wellness</div></div>
      </aside>
      <article className="min-w-0 rounded-xl border border-navy/10 bg-white p-5 sm:p-9">
        <h2 className="mb-6 font-display text-3xl font-normal text-navy">Why I Created Fixer Nation</h2>
<p className="mb-5 text-base leading-relaxed text-ink">From the moment we take our first breath, our journey of fixing things begins.</p>
<p className="mb-5 text-base leading-relaxed text-ink">As newborns, we depend on others to understand our needs. We cry when we are hungry, uncomfortable, frightened or simply in need of someone to hold us. We don't understand what needs to be fixed or how to fix it. We simply know that we need someone who can help.</p>
<p className="mb-5 text-xl font-bold text-navy">We look for our Fixer.</p>
<p className="mb-5 text-base leading-relaxed text-ink">As we grow, we discover who our Fixers are. They may be our parents, grandparents, teachers, friends, mentors or the other people who guide us through life. Through their knowledge, experiences and encouragement, we begin learning how to navigate the world around us.</p>
<p className="mb-5 text-base leading-relaxed text-ink">With every experience, we develop our own ability to become Fixers.</p>
<p className="mb-5 text-base leading-relaxed text-ink">Yet, somewhere along life's journey, we inevitably encounter an issue for which we cannot immediately find an answer. The people we have relied upon may not have the solution. The lessons we have learned may no longer be enough, and we find ourselves asking:</p>
<p className="mb-5 text-base leading-relaxed text-ink">Who can fix this? Where do I turn? What do I do now?</p>
<p className="mb-5 text-base leading-relaxed text-ink">Today, we can go online and find a tutorial on how to fix almost anything. But where do we go when we need help understanding ourselves, overcoming our challenges, strengthening our confidence or improving the quality of our lives?</p>
<p className="mb-5 text-base leading-relaxed text-ink">That question is at the heart of why I created Fixer Nation.</p>
<p className="mb-5 text-base leading-relaxed text-ink">Through my years of experience in education, business, writing and navigating life's challenges, I have come to believe that there is a Fixer within each and every one of us.</p>
<p className="mb-5 text-xl font-bold text-navy">We just don't know it yet.</p>
<p className="mb-5 text-base leading-relaxed text-ink">Being a Fixer does not mean having all the answers. It does not mean facing every challenge alone. It means learning to recognize an issue, explore possible answers, seek guidance when needed and develop the confidence to take meaningful steps forward.</p>
<p className="mb-5 text-base leading-relaxed text-ink">It is not about becoming someone else. It is about becoming the best version of who you already are.</p>
<p className="mb-5 text-base leading-relaxed text-ink">I created the Fixer Nation Positivity, Health &amp; Wellness Network to provide a welcoming online environment where people from all walks of life can discover their inner Fixer.</p>
<p className="mb-5 text-base leading-relaxed text-ink">I call it The Health Club for Your Mind, Body &amp; Soul™.</p>
<p className="mb-5 text-base leading-relaxed text-ink">Just as we exercise our bodies to become physically stronger, we can exercise our minds, strengthen our emotional resilience, nurture healthy relationships and develop daily habits that support our overall well-being.</p>
<p className="mb-5 text-base leading-relaxed text-ink">Through our Morning Boost, Wellness Journey, Brain Builder activities, books, educational resources, positive community and service provider network, Fixer Nation brings together resources to help you navigate life's issues and explore meaningful answers.</p>
<p className="mb-5 text-base leading-relaxed text-ink">It is also an alternative to the negativity we so often encounter on traditional social media; a place where your time online can contribute something positive to your life and the lives of others.</p>
<p className="mb-5 text-base leading-relaxed text-ink">My mission is not to tell you who to become. It is to help you discover the potential that has been within you all along.</p>
<p className="mb-5 text-base leading-relaxed text-ink">You don't need to be perfect. You don't need to have everything figured out. You simply need to be willing to learn, grow and take that next step.</p>
<p className="mb-5 text-xl font-bold text-navy">You Are the Fixer. Believe in yourself.</p>
<p className="mb-5 text-base leading-relaxed text-ink">Join Fixer Nation and begin your journey toward becoming the best version of yourself.</p>
<p className="mb-5 text-base leading-relaxed text-ink">And always remember:</p>
<p className="my-8 rounded-xl bg-navy p-6 font-display text-2xl text-white">“There are no problems in life, only issues and answers.”</p>
<p className="font-bold text-navy">Anthony J. Placito</p>
<p className="font-bold text-navy">Author, Founder and Creator of Fixer Nation</p>
        <div className="mt-6 flex flex-wrap gap-3"><Link href="/join" className="rounded-lg bg-amber px-5 py-3 text-sm font-bold text-navy-dark">Join Fixer Nation</Link><Link href="/ask-the-fixer" className="rounded-lg border border-navy px-5 py-3 text-sm font-bold text-navy">Ask The Fixer</Link></div>
      </article>
    </section>
    <section className="bg-cream-panel px-5 py-12 sm:px-8 lg:py-16">
      <div className="mx-auto max-w-6xl">
        <h2 className="mb-3 text-center font-display text-4xl font-normal text-navy">Four Titles, One Philosophy</h2>
        <p className="mx-auto mb-8 max-w-2xl text-center text-ink-soft">Every story offers an opportunity to grow. Through his writing, Anthony encourages readers to rethink their past, redefine their future and approach decision-making with purpose.</p>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">{BOOKS.map(book => <Link key={book.title} href={book.href} className="rounded-xl bg-white p-3 text-center shadow-sm"><Image src={book.cover} alt={book.title} width={360} height={240} className="aspect-[3/2] w-full object-contain" /><span className="mt-2 block text-sm font-bold text-navy">{book.title}</span></Link>)}</div>
      </div>
    </section>
    <section className="bg-forest px-5 py-14 text-center text-white"><h2 className="font-display text-3xl font-normal text-white sm:text-5xl">You Are the Fixer.</h2><p className="mx-auto mt-4 max-w-xl text-white/80">The issue doesn't have to be the end of your story. It's just the beginning.</p><Link href="/join" className="mt-6 inline-flex rounded-lg bg-amber px-6 py-3 font-bold text-navy-dark">Join Fixer Nation</Link></section>
  </>
);
AboutPage.getLayout = page => <SiteLayout>{page}</SiteLayout>;
export default AboutPage;
