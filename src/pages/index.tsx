import Head from "next/head";
import Link from "next/link";
import Image from "next/image";
import { useState, type FormEvent } from "react";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { DailyPositivityBoost, type DailyPositivityBoostProps } from "@/components/home/DailyPositivityBoost";
import { getTodaysPositivityBoost } from "@/lib/positivityBoost";
import type { NextPageWithLayout } from "@/types/next";

const recommendations = {
  clarity: ["Look at the issue from a fresh perspective.", "Explore life situations and discover resources that may help you identify a next step.", "Explore issues", "/issues"],
  habits: ["Start with one manageable action.", "Find an existing challenge that fits your goals and build momentum one day at a time.", "Browse challenges", "/challenges"],
  connection: ["Find people who want to grow, too.", "Explore the community and upcoming events for meaningful conversations and shared experiences.", "Explore community", "/network"],
  purpose: ["Give your next step some direction.", "Explore guided pathways with structured activities and resources.", "Browse pathways", "/pathways"],
  perspective: ["Practice positivity, one day at a time.", "Start with a Morning Boost and discover a different way to look at everyday life.", "Read Morning Boost", "/morning-boost"],
  help: ["You don't have to figure it out alone.", "Explore issue topics or ask The Fixer for a personal perspective.", "Ask The Fixer", "/ask-the-fixer"],
} as const;

function NewsletterForm() {
  const [subFirstName, setSubFirstName] = useState("");
  const [subEmail, setSubEmail] = useState("");
  const [subState, setSubState] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [subError, setSubError] = useState("");
  async function handleSubscribe(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (subState === "submitting") return;
    setSubState("submitting");
    setSubError("");
    try {
      const res = await fetch("/api/public/subscribe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: subEmail, firstName: subFirstName || undefined }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setSubError(data.error ?? "That didn't go through. Double-check your email and try again.");
        setSubState("error");
      } else setSubState("done");
    } catch {
      setSubError("That didn't go through. Double-check your email and try again.");
      setSubState("error");
    }
  }
  return subState === "done" ? <div className="newsletter-form" role="status"><strong>You're subscribed!</strong><p>Thanks for signing up. We'll send you the newsletter when it goes out.</p></div> : (
    <form className="newsletter-form" onSubmit={handleSubscribe}>
      <label htmlFor="fn-newsletter-name">First name (optional)</label>
      <input id="fn-newsletter-name" placeholder="First name (optional)" autoComplete="given-name" value={subFirstName} onChange={e => setSubFirstName(e.target.value)} />
      <label htmlFor="fn-newsletter-email">Email address</label>
      <input id="fn-newsletter-email" type="email" placeholder="you@email.com" autoComplete="email" required value={subEmail} onChange={e => setSubEmail(e.target.value)} />
      <button className="btn primary" type="submit" disabled={subState === "submitting"}>{subState === "submitting" ? "Subscribing…" : "Subscribe"}</button>
      {subState === "error" && <p role="alert">{subError}</p>}
    </form>
  );
}
interface Props { positivityBoost: DailyPositivityBoostProps }
const HomePage: NextPageWithLayout<Props> = ({ positivityBoost }) => {
  const [selected, setSelected] = useState<keyof typeof recommendations>("clarity");
  const recommendation = recommendations[selected];
  return <>
    <Head><title>Fixer Nation | The Health Club for Your Mind, Body &amp; Soul™</title><meta name="description" content="You are the Fixer. Discover the power of positivity, strengthen your mind, explore answers to life's issues and build healthy habits in a positive community." /></Head>
    <div className="fn-v62" id="top">
<section aria-labelledby="hero-title" className="hero"><div className="wrap"><div><div className="eyebrow">Positivity · Health · Wellness</div><h1 id="hero-title">You Are <br /><em>the Fixer.</em></h1><p className="hero-affirm">Believe in yourself. Discover your potential.</p><p>You are already a Fixer. You just don’t know it yet. Turn life’s issues into opportunities to find answers, strengthen your mind, practice positivity and become the best version of yourself.</p><div className="actions"><Link className="btn primary" href="/join">Join Fixer Nation</Link><a className="btn outline" href="#what-is-a-fixer">Discover the Fixer Within ↓</a></div><div className="tagline">The Health Club for Your Mind, Body &amp; Soul™</div></div><div className="hero-art"><div className="art-copy"><span>The Fixer Nation philosophy</span><strong>There are no problems in life…<br />only issues and answers.</strong></div></div></div></section>
<div className="ribbon"><div className="wrap"><span>01   Issues &amp; answers</span><span>02   Positivity</span><span>03   A healthy mind</span><span>04   Health &amp; wellness</span></div></div>
<section id="daily-positivity-boost" className="wrap boost-region" aria-label="Daily Positivity Boost"><DailyPositivityBoost {...positivityBoost} /></section>
<section className="section wrap philosophy" id="philosophy"><div className="feature-head"><div><div className="eyebrow">A different way to think. A better way to live.</div><h2>Better thinking begins here.</h2><p className="lead">We can't always choose what life brings us. We can choose how we respond, where we look for support and what we do next.</p></div></div><div className="pillar-grid"><article className="pillar"><span className="symbol">◇</span><h3>Issues &amp; answers</h3><p>Recognize the issue. Consider a different perspective. Look for a practical next step.</p></article><article className="pillar"><span className="symbol">☼</span><h3>Positivity</h3><p>Positivity isn't pretending everything is fine. It's a practice that makes room for possibility.</p></article><article className="pillar"><span className="symbol">◎</span><h3>A healthy mind</h3><p>Give your mind the same attention, care and exercise you give your body.</p></article><article className="pillar"><span className="symbol">✳</span><h3>Health &amp; wellness</h3><p>Make time for healthier habits, meaningful connections and a more balanced life.</p></article></div><div className="connectline"><strong>What brings it all together?</strong> A community that believes we can grow, learn and support one another.</div></section>
<section aria-labelledby="fixer-title" className="section wrap" id="what-is-a-fixer"><div className="feature-head"><div><div className="eyebrow">Living the Fixer Life™</div><h2 id="fixer-title">What is a Fixer?</h2><p className="fixer-quote">The issue doesn’t have to be the end of your story. <strong>It’s just the beginning.</strong></p><p className="lead">A Fixer is someone who recognizes that life’s issues present opportunities to discover answers, learn and grow. Being a Fixer doesn’t mean having all the answers or facing every challenge alone. It means believing in yourself, welcoming new perspectives and taking the next step.</p></div></div><div className="pillar-grid fixer-traits"><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">◇</span><h3>Recognize the issue</h3><p>Recognizes issues without allowing them to define their identity.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">↗</span><h3>Look for answers</h3><p>Looks for answers rather than remaining focused on obstacles.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">✚</span><h3>Ask for help</h3><p>Understands that asking for help is a sign of strength.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">◎</span><h3>Learn and grow</h3><p>Learns from experiences, mistakes and setbacks.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">✓</span><h3>Take meaningful action</h3><p>Takes responsibility for what is within their control.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">☼</span><h3>Build healthy habits</h3><p>Develops positive habits that support their well-being.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">✳</span><h3>Encourage others</h3><p>Encourages and supports others on their journey.</p></article><article className="pillar fixer-trait"><span aria-hidden="true" className="symbol">→</span><h3>Keep becoming better</h3><p>Strives to become a better version of themselves every day.</p></article></div><div className="connectline"><strong>Being a Fixer is not about perfection.</strong> It is a way of thinking, a way of growing and a way of living.</div><div className="fixer-affirmation"><strong>You Are the Fixer.</strong><span>Believe in yourself. Every positive step matters.</span></div><div className="actions"><a className="btn primary" href="#discover">Explore Issues &amp; Answers ↓</a><Link className="btn outline" href="/about">Discover the Fixer within you</Link></div></section>
<section className="daily section" id="daily"><div className="wrap"><div className="eyebrow">Start every day with a Fixer mindset</div><h2>Exercise your mind. Enrich your life.</h2><p className="lead">A healthy mind deserves daily attention. Start with inspiration, practice a positive habit and take one small step toward better well-being. You are the Fixer. Make today count.</p><div className="daily-grid"><article className="tile featured"><span className="number">01 / DAILY INSPIRATION</span><h3>Morning Boost™</h3><p>Give your mind a positive start with a fresh perspective and something meaningful to think about today.</p><Link href="/morning-boost">Read today's Morning Boost ↗</Link></article><article className="tile"><span className="number">02 / MENTAL FITNESS</span><h3>Brain Builder</h3><p>Give your mind a workout with short activities that encourage gratitude, perspective, focus and kindness.</p><Link href="/tune-your-brain">Explore Brain Builder</Link></article><article className="tile"><span className="number">03 / TAKE ACTION</span><h3>Challenges</h3><p>Build healthier habits through guided challenges, one achievable action at a time.</p><Link href="/challenges">Discover challenges ↗</Link></article></div></div></section>
<section className="section wrap" id="discover"><div className="split"><div><div className="eyebrow">Issues &amp; answers · Start where you are</div><h2>Life has issues. Let’s find answers.</h2><p className="lead">Every issue is different. You are the Fixer, and you do not need to find every answer alone. Choose something you’d like to work through and discover a resource that may help you take a first step.</p><p className="note">Your selection stays on this page. No personal information is sent or saved.</p></div><div><div aria-label="Choose an issue or area of growth" className="choice-grid" id="choices" role="group"><button type="button" className="choice" aria-pressed={selected === "clarity"} onClick={() => setSelected("clarity")}><i aria-hidden="true">◎</i> Find clarity</button><button type="button" className="choice" aria-pressed={selected === "habits"} onClick={() => setSelected("habits")}><i aria-hidden="true">↗</i> Build better habits</button><button type="button" className="choice" aria-pressed={selected === "connection"} onClick={() => setSelected("connection")}><i aria-hidden="true">✳</i> Feel connected</button><button type="button" className="choice" aria-pressed={selected === "purpose"} onClick={() => setSelected("purpose")}><i aria-hidden="true">◇</i> Find direction</button><button type="button" className="choice" aria-pressed={selected === "perspective"} onClick={() => setSelected("perspective")}><i aria-hidden="true">☼</i> Change my perspective</button><button type="button" className="choice" aria-pressed={selected === "help"} onClick={() => setSelected("help")}><i aria-hidden="true">?</i> Work through an issue</button></div><div aria-live="polite" className="recommend"><div className="eyebrow">Your starting point</div><h3 id="rec-title">{recommendation[0]}</h3><p id="rec-desc">{recommendation[1]}</p><Link id="rec-link" href={recommendation[3]}>{recommendation[2]}</Link></div></div></div></section>
<section className="section wrap" id="growth"><div className="feature-head"><div><div className="eyebrow">The health club for your mind</div><h2>Build the habits. Develop the mindset. Live the Fixer Life.</h2><p className="lead">Just as a health club helps you work on your physical fitness, Fixer Nation gives you a place to strengthen your mind, develop positive habits and discover your potential.</p></div></div><div className="grid"><Link className="feature" href="/account/home"><span className="symbol">◎</span><h3>My Journey</h3><p>Check in, set goals, reflect, build your personal plan and follow your progress.</p><span className="go">Discover your personal space ↗</span></Link><Link className="feature" href="/pathways"><span className="symbol">↗</span><h3>Guided pathways</h3><p>Explore structured experiences that turn good intentions into meaningful action.</p><span className="go">Explore pathways ↗</span></Link><Link className="feature" href="/books"><span className="symbol">▤</span><h3>Books &amp; insights</h3><p>Discover new ideas and practical perspectives through books, articles and resources.</p><span className="go">Browse books ↗</span></Link><Link className="feature" href="/ask-the-fixer"><span className="symbol">?</span><h3>Ask The Fixer</h3><p>Bring a real question to a real person when you're looking for a different perspective.</p><span className="go">Ask a question ↗</span></Link><Link className="feature" href="/providers"><span className="symbol">✚</span><h3>Professional support</h3><p>Explore the provider network when you need additional qualified assistance.</p><span className="go">Find a provider ↗</span></Link><Link className="feature" href="/events"><span className="symbol">✳</span><h3>Events &amp; connections</h3><p>Find opportunities to learn, meet others and share experiences.</p><span className="go">Explore events ↗</span></Link><Link className="feature" href="/account/checkin"><span className="symbol">☼</span><h3>Daily check-in</h3><p>Make time to notice how you're feeling and reflect on your day.</p><span className="go">Check in ↗</span></Link><Link className="feature" href="/account/my-plan"><span className="symbol">≡</span><h3>My Fixer Plan</h3><p>Build a personal plan with useful activities, resources and next steps.</p><span className="go">Explore your plan ↗</span></Link><Link className="feature" href="/account/reflections"><span className="symbol">✎</span><h3>My Reflections</h3><p>Keep a private journal and make space for your thoughts.</p><span className="go">Explore reflections ↗</span></Link><Link className="feature" href="/blog"><span className="symbol" aria-hidden="true">▤</span><h3>Blogs</h3><p>Discover practical perspectives you can apply to everyday life.</p><span className="go">Explore blogs</span></Link><Link className="feature" href="/resources"><span className="symbol" aria-hidden="true">▤</span><h3>Resources library</h3><p>Explore guides and tools that support your personal growth.</p><span className="go">Explore resources library</span></Link></div></section>
<section className="story section on-dark" id="community"><div className="wrap"><div aria-label="Existing Fixer Nation community image, if available" className="story-image" role="img"></div><div><div className="eyebrow">The Nation in Fixer Nation</div><h2>Fixers Helping Fixers.</h2><p>Most platforms are designed to keep you scrolling. Fixer Nation is designed to help you grow.</p><p>Being a Fixer does not mean finding every answer on your own. Share perspectives, encourage one another and learn from people who want to grow.</p><p>Discover groups, conversations, members and events built around purposeful connection.</p><Link className="btn primary" href="/network">Find your people ↗</Link><Link className="btn outline" href="/network/groups">Explore community groups</Link></div></div></section>
<section className="section wrap founder"><figure className="portrait"><Image alt="Anthony J. Placito, author and founder" decoding="async" height={1274} loading="lazy" src="/images/anthony-v62.jpg" width={1122} /><figcaption>Anthony J. Placito</figcaption></figure><div><div className="eyebrow">Meet the Author · Anthony J. Placito</div><h2>Why I Created Fixer Nation</h2><div className="quote">“There are no problems in life… only issues and answers.”</div><p className="lead">Throughout our lives, we search for people, knowledge and resources to help us navigate our challenges. What many of us have yet to discover is that we also possess the ability to become Fixers ourselves. I created Fixer Nation to help people discover that potential and provide them with resources to develop it.</p><div className="actions"><Link className="btn primary" href="/about">Read My Story ↗</Link><Link className="btn outline" href="/ask-the-fixer">Ask The Fixer ↗</Link></div></div></section>
<section aria-labelledby="family-title" className="section wrap" id="brand-family"><div className="feature-head"><div><div className="eyebrow">The Fixer Nation brand family</div><h2 id="family-title">One philosophy. Three divisions. One shared mission.</h2><p className="lead">Discover the Fixer within, at every stage of life.</p></div></div><div className="grid division-grid"><Link className="feature" href="/join"><span aria-hidden="true" className="symbol">☼</span><h3>Positivity, Health &amp; Wellness Network</h3><p>Discover the Fixer within you and develop the daily habits to live the Fixer Life.</p><span className="go">Explore membership →</span></Link><a className="feature" href="https://fixernationeducation.com/" rel="noopener noreferrer" target="_blank"><span aria-hidden="true" className="symbol">◎</span><h3>Fixer Nation Education</h3><p>Help learners discover their inner Fixer early in life and develop the skills to navigate life’s challenges.</p><span className="go">Visit separate Education website ↗</span></a><Link className="feature" href="/books"><span aria-hidden="true" className="symbol">▤</span><h3>Fixer Nation Issues &amp; Answers Short Story Book Series</h3><p>Discover meaningful life lessons through stories that encourage reflection, understanding and personal growth.</p><span className="go">Explore books →</span></Link></div><p className="division-note">Shared philosophy, distinct experiences. Fixer Nation Education remains a separate application.</p></section>
<section className="section wrap" id="member-stories"><div className="feature-head"><div><div className="eyebrow">Member perspectives</div><h2>What changes for members</h2><p className="lead">Common themes from members who've built a daily habit with Fixer Nation.</p></div></div><div className="grid"><article className="feature"><h3>Greater sense of clarity</h3><p>Members describe feeling less overwhelmed once the Morning Boost becomes a daily habit.</p></article><article className="feature"><h3>Stronger support system</h3><p>The Community and Vetted Pro Network give members somewhere real to turn.</p></article><article className="feature"><h3>More confident decisions</h3><p>Better thinking leads to better choices. Members use FN's daily content to work through decisions before making them.</p></article></div><div className="member-story"><Image src="/images/review_profile.png" alt="Fixer Nation member" width={260} height={260} loading="lazy" /><div><h3>Real results from real members</h3><blockquote>“Fixer Nation gave me a daily habit I could actually stick to. It was also the first place I felt comfortable asking real questions when I got stuck.”</blockquote><p>Fixer Nation Community Member</p></div></div></section>
<section className="section footer-cta on-dark"><div className="wrap"><div className="eyebrow">Your next chapter starts here</div><h2>Your past doesn’t define you. Your future is still yours to create.</h2><p className="closing-affirm">You Are the Fixer. Believe in yourself.</p><p>Take the next step toward discovering your potential, strengthening your well-being and becoming the best version of yourself.</p><div className="actions"><Link className="btn primary" href="/join">Join Fixer Nation ↗</Link><a className="btn outline" href="#discover">Explore your options ↑</a></div></div></section>
<section className="newsletter section"><div className="wrap"><div><div className="eyebrow">Keep a little positivity in your inbox</div><h2>Good things are worth sharing.</h2><p className="lead">Stay connected with book news, mindset prompts and insights from Fixer Nation.</p></div><NewsletterForm /></div></section>
    </div>
    <style jsx global>{`.fn-v62{--navy:#1f3a54;--deep:#1f3a54;--gold:#f2a93c;--cream:#faf9f6;--forest:#2c4238;--muted:#566675;--line:#dfdfd8;--white:#fff;--serif:Georgia,"Times New Roman",serif}
.fn-v62 *{box-sizing:border-box}
.fn-v62{margin:0;background:var(--cream);font-family:Arial,Helvetica,sans-serif;color:var(--deep);line-height:1.55}
.fn-v62 a{color:inherit}
.fn-v62 button,.fn-v62 input{font:inherit}
.fn-v62 button,.fn-v62 a{-webkit-tap-highlight-color:transparent}
.fn-v62 a:focus-visible,.fn-v62 button:focus-visible{outline:3px solid #c8811d;outline-offset:4px}
.fn-v62 button{cursor:pointer}
.fn-v62 h1,.fn-v62 h2,.fn-v62 h3,.fn-v62 p{margin:0}
.fn-v62 h1,.fn-v62 h2{font-family:var(--serif);font-weight:400;line-height:1.05;letter-spacing:-.045em}
.fn-v62 h2{font-size:clamp(2.25rem,4.5vw,4rem)}
.fn-v62 h3{line-height:1.2}
.fn-v62 p{line-height:1.65}
.fn-v62 .wrap{max-width:none;margin:auto;padding-inline:clamp(20px,5vw,70px)}
.fn-v62 .btn{display:inline-flex;justify-content:center;align-items:center;gap:9px;text-decoration:none;border:0;border-radius:6px;padding:14px 20px;font-size:14px;font-weight:800;transition:background .15s;color:var(--deep)}
.fn-v62 .primary{background:var(--gold)}
.fn-v62 .primary:hover{background:#ffbf5b}
.fn-v62 .outline{border:1px solid #9caaae;color:inherit;background:transparent}
.fn-v62 .outline:hover{background:#ffffff18}
.fn-v62 .small{padding:11px 15px}
.fn-v62 .hero{position:relative;overflow:hidden;background:var(--navy);color:white}
.fn-v62 .hero .wrap{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(28px,6vw,90px);align-items:center;min-height:555px;padding-block:65px}
.fn-v62 .eyebrow{text-transform:uppercase;letter-spacing:.17em;font-size:11px;font-weight:800;color:#926020}
.fn-v62 .hero .eyebrow,.fn-v62 .on-dark .eyebrow{color:#f2bb66}
.fn-v62 .hero h1{font-size:clamp(3.15rem,6.5vw,6.1rem);max-width:700px;margin:17px 0 20px}
.fn-v62 .hero h1 em{color:#f8c36f;font-style:normal}
.fn-v62 .hero p{max-width:515px;color:#d7e3e7;font-size:17px}
.fn-v62 .actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:26px}
.fn-v62 .tagline{font-size:12px;color:#b5c6cd;margin-top:24px}
.fn-v62 .hero-art{position:relative;min-height:380px;border:1px solid #ffffff28;border-radius:150px 150px 12px 12px;overflow:hidden;background:linear-gradient(155deg,#1f3a54,#2c4238 68%,#b18b55)}
.fn-v62 .hero-art:before{content:"";position:absolute;inset:0;background:linear-gradient(0deg,#1f3a54d9,transparent 75%),url("/images/hero-wellness.jpg") center/cover;opacity:.83}
.fn-v62 .hero-art:after{content:"";position:absolute;width:240px;height:240px;top:38px;left:calc(50% - 120px);border:1px solid #ffffff35;border-radius:50%;box-shadow:0 0 0 30px #ffffff08,0 0 0 60px #ffffff06}
.fn-v62 .art-copy{position:absolute;z-index:1;bottom:24px;left:25px;right:25px}
.fn-v62 .art-copy strong{font-family:var(--serif);font-weight:400;font-size:clamp(25px,3.2vw,42px);line-height:1.1;display:block}
.fn-v62 .art-copy span{font-size:11px;letter-spacing:.15em;color:#f6c579;text-transform:uppercase}
.fn-v62 .ribbon{background:var(--gold);color:var(--deep)}
.fn-v62 .ribbon .wrap{display:flex;justify-content:center;gap:clamp(24px,5vw,72px);padding-block:16px;font-size:12px;font-weight:800;letter-spacing:.09em;text-transform:uppercase}
.fn-v62 .section{padding-block:clamp(50px,7vw,95px)}
.fn-v62 .section h2{margin:11px 0 14px}
.fn-v62 .lead{max-width:660px;color:var(--muted)}
.fn-v62 .split{display:grid;grid-template-columns:.8fr 1.2fr;gap:clamp(25px,6vw,85px);align-items:start}
.fn-v62 .choice-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.fn-v62 .choice{border:1px solid var(--line);background:white;border-radius:9px;text-align:left;padding:14px;font-weight:700;color:var(--deep);display:flex;align-items:center;gap:10px;min-height:58px}
.fn-v62 .choice[aria-pressed=true]{border:2px solid var(--navy);background:#e9f0f3;padding:13px}
.fn-v62 .choice i{font:normal 24px Georgia;color:#9d630e}
.fn-v62 .recommend{margin-top:16px;border-left:4px solid var(--gold);background:#eeeae0;border-radius:0 8px 8px 0;padding:19px}
.fn-v62 .recommend h3{font-size:19px;margin:5px 0}
.fn-v62 .recommend p{font-size:14px;color:#41525b}
.fn-v62 .recommend a{font-weight:800;font-size:13px;display:inline-block;margin-top:12px}
.fn-v62 .daily{background:#eaece5}
.fn-v62 .daily-grid{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:15px;margin-top:29px}
.fn-v62 .tile{background:white;border:1px solid #dce0d8;border-radius:12px;padding:25px;display:flex;flex-direction:column;min-height:225px}
.fn-v62 .tile .number{font-size:11px;color:#8b5a19;font-weight:800;letter-spacing:.15em}
.fn-v62 .tile h3{font-size:23px;margin:22px 0 10px}
.fn-v62 .tile p{font-size:14px;color:var(--muted);margin-bottom:20px}
.fn-v62 .tile a{font-weight:800;margin-top:auto;font-size:13px;text-decoration:none}
.fn-v62 .tile a:hover{text-decoration:underline}
.fn-v62 .featured{background:var(--forest);color:white;border:0}
.fn-v62 .featured .number{color:#f9c575}
.fn-v62 .featured p{color:#d7e2d9}
.fn-v62 .featured h3{font:32px/1.15 var(--serif)}
.fn-v62 .featured a{color:#f9c575}
.fn-v62 .feature-head{display:flex;justify-content:space-between;gap:20px;align-items:end}
.fn-v62 .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:28px}
.fn-v62 .feature{display:block;background:#fff;border:1px solid var(--line);border-radius:9px;padding:23px;text-decoration:none}
.fn-v62 .feature:hover{border-color:#9a650e;box-shadow:0 6px 20px #1f3a540d}
.fn-v62 .feature .symbol{font:27px/1 Georgia;color:#a46512;display:block;margin-bottom:20px}
.fn-v62 .feature h3{font-size:19px;margin-bottom:8px}
.fn-v62 .feature p{color:var(--muted);font-size:14px}
.fn-v62 .feature .go{display:block;font-size:13px;font-weight:800;margin-top:17px}
.fn-v62 .story{background:var(--navy);color:#fff}
.fn-v62 .story .wrap{display:grid;grid-template-columns:1fr 1fr;gap:clamp(25px,6vw,75px);align-items:center}
.fn-v62 .story-image{min-height:340px;background:linear-gradient(145deg,#6f8792,#203b46);border-radius:10px;position:relative;overflow:hidden}
.fn-v62 .story-image:before{content:"";position:absolute;inset:0;background:url("/images/community.jpg") center/cover}
.fn-v62 .story p{color:#d8e4eb;margin:16px 0}
.fn-v62 .founder{display:grid;grid-template-columns:.7fr 1.3fr;align-items:center;gap:clamp(25px,6vw,75px)}
.fn-v62 .portrait{min-height:300px;border-radius:10px;background:transparent;position:relative}
.fn-v62 .portrait span{position:absolute;bottom:12px;left:12px;padding:6px 10px;background:#faf9f6e8;border-radius:4px;font-size:12px}
.fn-v62 .quote{font:clamp(2.15rem,4.4vw,3.7rem)/1.13 var(--serif);letter-spacing:-.03em;color:var(--navy);margin:15px 0}
.fn-v62 .footer-cta{background:var(--forest);color:white;text-align:center}
.fn-v62 .footer-cta h2{max-width:850px;margin:12px auto}
.fn-v62 .footer-cta p{max-width:620px;margin:15px auto;color:#dce6dd}
.fn-v62 .footer-cta .actions{justify-content:center}
.fn-v62 .footer{background:var(--deep);color:#d5e0e6;padding:35px 0}
.fn-v62 .footer a{font-size:13px;margin-right:15px}
.fn-v62 .footer small{display:block;margin-top:12px;color:#afc2ca}
.fn-v62 .note{font-size:12px;color:#55636a;margin-top:10px}
.fn-v62 .test-note{font-size:12px;padding:12px;background:#f4ecda;border-radius:6px;margin-top:15px}
@media (max-width:900px){.fn-v62 .hero .wrap,.fn-v62 .story .wrap,.fn-v62 .split,.fn-v62 .founder{grid-template-columns:1fr}
.fn-v62 .hero .wrap{min-height:0;padding-block:50px}
.fn-v62 .hero-art{min-height:285px;max-width:550px;border-radius:100px 100px 10px 10px}
.fn-v62 .daily-grid{grid-template-columns:1fr 1fr}
.fn-v62 .featured{grid-column:1/-1}
.fn-v62 .grid{grid-template-columns:repeat(2,1fr)}.fn-v62 .grid>:last-child:nth-child(odd),.fn-v62 .daily-grid>:last-child:nth-child(odd){grid-column:1/-1}
.fn-v62 .ribbon .wrap{flex-wrap:wrap;justify-content:center}
.fn-v62 .ribbon .wrap span{font-size:10px}}
@media (max-width:500px){.fn-v62 .hero h1{font-size:3.25rem}
.fn-v62 .daily-grid,.fn-v62 .grid{grid-template-columns:1fr}
.fn-v62 .choice-grid{gap:8px}
.fn-v62 .choice{font-size:13px;padding:10px}
.fn-v62 .choice[aria-pressed=true]{padding:9px}
.fn-v62 .feature-head{display:block}
.fn-v62 .tile{min-height:0}
.fn-v62 .hero-art{min-height:240px}
.fn-v62 .ribbon .wrap{gap:12px}
.fn-v62 .portrait{min-height:240px}
.fn-v62 .story-image{min-height:240px}}
@media (prefers-reduced-motion:reduce){.fn-v62 *{scroll-behavior:auto!important;transition:none!important}}
.fn-v62 .hero .wrap{min-height:590px;grid-template-columns:1.14fr .86fr;gap:clamp(30px,5vw,70px)}
.fn-v62 .hero h1{font-size:clamp(3.2rem,6.2vw,6.1rem);letter-spacing:-.055em}
.fn-v62 .hero .tagline{color:#f4d6a4;font-weight:700;letter-spacing:.01em;font-size:15px}
.fn-v62 .hero-art{min-height:405px;border-radius:140px 140px 12px 12px}
.fn-v62 .hero-art:before{background:linear-gradient(0deg,#1f3a54f5 0%,#1f3a5470 55%,transparent 100%),url("/images/hero-wellness.jpg") center/cover}
.fn-v62 .hero-art:after{top:30px}
.fn-v62 .art-copy strong{font-size:clamp(27px,3.3vw,42px);margin-top:10px}
.fn-v62 .ribbon .wrap{font-size:11px;letter-spacing:.05em}
.fn-v62 .pillar-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-top:30px}
.fn-v62 .pillar{border:1px solid #d9ded4;border-radius:10px;background:#fff;padding:26px 22px;min-height:220px}
.fn-v62 .pillar:nth-child(1){background:#1f3a54;color:white;border-color:#1f3a54}
.fn-v62 .pillar:nth-child(2){background:#f8eacf;border-color:#f8eacf}
.fn-v62 .pillar:nth-child(3){background:#2c4238;color:white;border-color:#2c4238}
.fn-v62 .pillar:nth-child(4){background:#e4ecef;border-color:#e4ecef}
.fn-v62 .pillar .symbol{font:35px Georgia;color:#a46413;display:block;margin-bottom:22px}
.fn-v62 .pillar:nth-child(1) .symbol,.fn-v62 .pillar:nth-child(3) .symbol{color:#f2bc69}
.fn-v62 .pillar h3{font-size:21px;margin-bottom:11px}
.fn-v62 .pillar p{font-size:14px;line-height:1.6}
.fn-v62 .connectline{padding:20px 0 0;color:var(--muted);font-size:15px}
.fn-v62 .connectline strong{color:var(--deep)}
.fn-v62 .daily{background:#e9eee7}
.fn-v62 .daily-note{display:flex;align-items:center;gap:15px;margin-top:20px;background:#f8faf5;padding:18px 20px;border-radius:10px;border:1px solid #d2ddd0}
.fn-v62 .daily-note>span{font:34px Georgia;color:#98621c}
.fn-v62 .daily-note p{font-size:13px;color:var(--muted)}
.fn-v62 .daily-note a{font-size:13px;font-weight:800;flex-shrink:0;margin-left:auto}
.fn-v62 .newsletter{background:#eee9dd}
.fn-v62 .newsletter .wrap{display:grid;grid-template-columns:1.2fr .8fr;gap:40px;align-items:center}
.fn-v62 .newsletter h2{font-size:clamp(2rem,4vw,3.2rem)}
.fn-v62 .newsletter-form{display:grid;gap:8px}
.fn-v62 .newsletter-form label{font-size:13px;font-weight:700}
.fn-v62 .newsletter-form input{border:1px solid #c9ccc3;background:white;border-radius:6px;padding:12px;min-width:0;width:100%}
.fn-v62 .newsletter-form a{font-size:13px;font-weight:700}
.fn-v62 .newsletter-form .note{margin:0}
.fn-v62 .feature:focus-visible,.fn-v62 .btn:focus-visible{outline-color:#b37516}
.fn-v62 .footer-cta .btn.outline{color:white}
.fn-v62 .hero .btn.outline{color:white}
.fn-v62 .hero h1 em{display:inline-block}
.fn-v62 .section[id]{scroll-margin-top:15px}
@media (max-width:1100px){.fn-v62 .pillar-grid{grid-template-columns:repeat(2,1fr)}}
@media (max-width:900px){.fn-v62 .hero .wrap{grid-template-columns:1fr;min-height:0}
.fn-v62 .hero-art{min-height:330px}
.fn-v62 .newsletter .wrap{grid-template-columns:1fr;gap:20px}
.fn-v62 .daily-note{flex-wrap:wrap}
.fn-v62 .daily-note a{margin-left:0}
.fn-v62 .hero h1{font-size:clamp(3rem,8vw,5.1rem)}}
@media (max-width:500px){.fn-v62 .hero h1{font-size:clamp(2.65rem,11vw,3.4rem)}
.fn-v62 .hero .actions .btn{width:100%}
.fn-v62 .hero-art{min-height:270px;border-radius:90px 90px 10px 10px}
.fn-v62 .pillar-grid{gap:9px}
.fn-v62 .pillar{padding:17px 13px;min-height:0}
.fn-v62 .pillar h3{font-size:18px}
.fn-v62 .pillar p{font-size:13px}
.fn-v62 .pillar .symbol{margin-bottom:12px}
.fn-v62 .ribbon .wrap{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fn-v62 .ribbon .wrap span{font-size:10px}
.fn-v62 .daily-note{align-items:start}
.fn-v62 .daily-note>span{display:none}}
.fn-v62 .footer a{display:inline-block;margin-bottom:8px}
@media (max-width:1150px) and (min-width:901px){}
.fn-v62 .founder .portrait{margin:0;min-width:0;min-height:0;background:transparent;overflow:hidden;border-radius:10px;display:flex;flex-direction:column;align-self:center;justify-self:center;width:100%;max-width:560px}
.fn-v62 .founder .portrait img{display:block;width:100%;height:auto;aspect-ratio:1122 / 1274;object-fit:cover;object-position:center}
.fn-v62 .founder .portrait figcaption{padding:10px 14px;font-size:13px;font-weight:700;color:var(--deep);background:#faf9f6;text-align:center}
.fn-v62 .fixer-traits{row-gap:16px}
.fn-v62 .fixer-trait{min-width:0}
.fn-v62 .division-note{font-size:.85rem;color:var(--muted);margin-top:18px}
.fn-v62 .founder h2{font-size:clamp(1.8rem,3vw,2.75rem);margin:12px 0 18px}
.fn-v62 .founder .quote{margin-bottom:16px}
.fn-v62 .founder-letter{min-width:0}
.fn-v62 .founder-letter p{margin:0 0 1.1em;line-height:1.75}
.fn-v62 .founder-letter .letter-signature{font-weight:700}
.fn-v62 .founder-letter .letter-quote{font-family:var(--serif);font-size:1.5rem;color:var(--forest)}
.fn-v62 .founder-letter .letter-intro{font-weight:700}
.fn-v62 .division-grid .feature{min-width:0}
.fn-v62 .hero h1{font-size:clamp(2.65rem,5vw,5.1rem);overflow-wrap:normal}
.fn-v62 .hero h1 em{display:inline-block}
.fn-v62 .story .btn+.btn{margin:10px 0 0 8px}
@media (max-width:540px){.fn-v62 .story .btn+.btn{margin-left:0}
.fn-v62 .hero h1{font-size:clamp(2.45rem,10vw,3.3rem)}}
.fn-v62 .hero .hero-affirm{color:#f8c36f;font-size:clamp(1.05rem,2.1vw,1.35rem);font-weight:700;margin-bottom:12px}
.fn-v62 .fixer-quote{font-family:var(--serif);font-size:clamp(1.45rem,2.9vw,2.2rem);line-height:1.3;color:var(--deep);max-width:760px;margin:0 0 14px}
.fn-v62 .fixer-quote strong{color:#925a13;font-weight:700}
.fn-v62 .fixer-affirmation{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px 20px;background:var(--forest);color:#fff;border-radius:10px;padding:18px 22px;margin-top:16px}
.fn-v62 .fixer-affirmation strong{font-family:var(--serif);font-size:clamp(1.4rem,3vw,2.15rem);color:#f8c36f;font-weight:400;line-height:1.2}
.fn-v62 .fixer-affirmation span{font-size:14px;color:#fff;line-height:1.5}
.fn-v62 .footer-cta .closing-affirm{font-size:clamp(1.25rem,2.5vw,1.75rem);font-weight:700;color:#f8c36f;margin-bottom:8px}
.fn-v62 h1,.fn-v62 h2,.fn-v62 h3{color:inherit}.fn-v62 a:hover{color:inherit}.fn-v62 .primary:hover{color:var(--deep)}.fn-v62 .eyebrow{display:block;background:transparent;padding:0;border-radius:0}.fn-v62 .on-dark h2,.fn-v62 .on-dark h3,.fn-v62 .hero h1{color:#fff}.fn-v62 .boost-region{padding-block:35px}.fn-v62 .boost-region .eyebrow{color:#1f3a54}.fn-v62 .boost-region p{line-height:1.5;text-align:center}.fn-v62 .boost-region .boost-intro{margin-top:12px}.fn-v62 .boost-region .boost-quote{margin:24px auto 0;font-size:clamp(1.5rem,3vw,2.25rem)}.fn-v62 .boost-region .boost-foot{margin-top:24px}.fn-v62 .member-story{margin-top:24px;display:grid;grid-template-columns:minmax(0,260px) 1fr;gap:24px;align-items:center;background:white;padding:24px;border:1px solid var(--line);border-radius:10px}.fn-v62 .member-story img{width:100%;height:auto}.fn-v62 .member-story blockquote{font-size:1.2rem;margin:12px 0}.fn-v62 .newsletter-form button:disabled{opacity:.6;cursor:wait}@media(max-width:600px){.fn-v62 .member-story{grid-template-columns:1fr}.fn-v62 .member-story img{max-width:180px}}
`}</style>
  </>;
};
HomePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;
export default HomePage;
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const positivityBoost = await getTodaysPositivityBoost();
  ctx.res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  return { props: { positivityBoost } };
};
