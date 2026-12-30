import Head from "next/head";
import Link from "next/link";
import { SiteLayout } from "@/components/layout/SiteLayout";
import type { NextPageWithLayout } from "@/types/next";

const PrivacyPage: NextPageWithLayout = () => {
  return (
    <>
      <Head>
        <title>Privacy Policy — Fixer Nation</title>
        <meta name="description" content="How Fixer Nation collects, uses, and protects your personal information." />
      </Head>

      <div className="w-full px-6 py-16 lg:px-8">
        <div className="mb-10">
          <span className="text-xs font-extrabold uppercase tracking-[0.08em] text-ink-soft">Legal</span>
          <h1 className="mt-2 text-4xl font-extrabold text-navy">Privacy policy</h1>
          <p className="mt-3 text-sm text-ink-soft">Last updated: December 26, 2026</p>
        </div>

        <div className="prose-legal">
          <p>
            Fixer Nation Issues and Answers ("Fixer Nation," "we," "us," or "our") operates
            fixernation.org. This page explains what information we collect when you use the
            site, why we collect it, and what rights you have over it. We keep this as short
            and plain as we can.
          </p>

          <h2>What we collect</h2>
          <p>
            When you create an account, we collect your name and email address. If you purchase
            a membership or product, we collect your billing details through Stripe (our payment
            processor). We never see or store your full credit card number.
          </p>
          <p>
            If you allow analytics, we collect basic usage data when you use the site. See
            "How we use website analytics" below for what that includes. We also collect any
            content you submit directly, such as questions sent to Ask The Fixer, posts made on
            FN Network, or messages sent to other members.
          </p>

          <h2>How we use it</h2>
          <p>
            We use your information to run the service: process your account, deliver membership
            content (Morning Boost, blog, community features), send transactional emails (receipts,
            password resets, email verification), and respond to questions you submit.
          </p>
          <p>
            As part of membership, or when you become a Brand Ambassador or Service Provider, we
            automatically subscribe you to Morning Boost, our daily email. You can turn this off
            anytime from your account settings or by using the unsubscribe link in any Morning
            Boost email.
          </p>
          <p>
            If you opt in to marketing emails, we may send you updates about new content and
            offers. You can unsubscribe at any time using the link in any email we send.
          </p>
          <p>
            We use aggregated usage data to understand how people use the site and where we can
            improve it. Most reports show totals for groups of people. While they are kept, a
            few Super Admins can also see individual recent visits, including the IP address and
            city. See "How we use website analytics" below.
          </p>

          <h2>Who we share it with</h2>
          <p>
            We do not sell your personal information. We share data only with third-party
            services that help us operate the site:
          </p>
          <ul>
            <li><strong>Stripe</strong> — payment processing. Subject to Stripe's privacy policy.</li>
            <li><strong>Cloudinary</strong> — media storage and image delivery.</li>
            <li><strong>Neon</strong> — managed PostgreSQL database hosting.</li>
            <li><strong>Vercel</strong> — web hosting and deployment infrastructure.</li>
            <li><strong>Cloudflare R2</strong> — file storage for uploaded images.</li>
            <li><strong>Metricool</strong> (website visit analytics, only if you allow analytics). Subject to Metricool's privacy policy.</li>
          </ul>
          <p>
            Each of these providers processes data only as needed to provide their service to us
            and is bound by appropriate data protection agreements.
          </p>
          <p>
            If you buy something on Fixer Market, the seller also gets the details they need to
            fill your order. See "When you buy on Fixer Market" below.
          </p>
          <p>
            We may disclose information if required by law or to protect the safety and security
            of our users or the platform.
          </p>

          <h2>When you buy on Fixer Market</h2>
          <p>
            Fixer Market sellers are independent businesses. When you pay for an item or book a
            service, that seller can see your name, your shipping address or the address where the
            work will be done, and what you ordered. They also see what you write to them in a
            booking message, a return or a case. We don't show them your email address or your
            card details. If you bought from several sellers at once, each one sees only their own
            part of the order.
          </p>
          <p>
            Sellers may use this information only to fill your order and help you with it, and to
            meet their own legal duties. If one uses it for anything else, tell us.
          </p>
          <p>
            You pay on a page run by Stripe, and your card details stay with Stripe. Stripe also
            uses your address to work out sales tax. If you dispute a charge with your bank, we
            may send Stripe and the bank your name, email address, delivery details and messages
            about the order to answer it.
          </p>
          <p>
            We keep a record of each order: what you bought, the address, what was paid and
            refunded, and the tax. We also keep the version of the buyer terms you accepted, with
            the time, your IP address and your browser type. Cases, bank disputes and their
            messages are kept with the order. If you write a review, it shows your first name and
            last initial.
          </p>

          <h2>How we use website analytics</h2>
          <p>
            If you allow analytics, we record which pages you view, how long a page is open and
            in view, how far you scroll, which marked buttons and links you click, the website
            you came from, and the campaign or referral link you used. We also note your browser,
            operating system, device type, language, and the state you appear to be in, worked
            out from your connection when you visit.
          </p>
          <p>
            If you allow analytics, we also record the IP address your connection uses and the
            city it seems to be in. We delete both after 30 days. We use them to see where visits
            come from and to filter out our own team's visits and abusive traffic. We do not store
            the full web address you visited or anything you type into a form. We do not record
            pages where you write reflections, check in, or send messages. If you are signed in, we
            may connect your visits to your account so we can understand how people go from
            visiting to joining. We use this to improve the site and to see which content and
            programs help members most.
          </p>
          <p>
            If you allow analytics, we also use Metricool, an outside analytics service, on our
            public pages. Metricool gets the web address of the page you are on, including
            anything after a question mark, plus the page you came from, your screen size and
            your IP address. It does not set cookies on your device. We only send this from
            public pages like the home, about, blog and resources pages. Nothing goes to
            Metricool from your account, the community, sign-in or sign-up pages, checkout or the
            admin area. If you choose No thanks, or your browser sends a Global Privacy Control
            signal, we send nothing. Metricool's own privacy policy covers what it does with the
            data.
          </p>
          <p>
            Separately, we count member activity from our own records: that a check-in was done,
            a challenge step or pathway stage was completed, a plan action was finished, a post
            or comment was made, an event registration was made, or a favorite was saved. We
            count that it happened, not what you wrote or how you felt, and we report the counts
            as totals. This does not depend on the analytics choice above.
          </p>
          <p>
            We keep detailed activity for 90 days and visit summaries for about 13 months, then
            delete them. Daily totals with no personal details are kept for about two years.
            Staff and test accounts are not counted. You can turn analytics off at any time from
            Privacy choices at the bottom of any page.
          </p>

          <h2>Cookies</h2>
          <p>
            We use cookies to keep you signed in. If you allow it, we also use our own analytics
            cookies to count visits and see which pages are most useful. See our{" "}
            <Link href="/cookie-policy">Cookie Policy</Link> for details.
          </p>

          <h2>Data retention</h2>
          <p>
            We keep your account data for as long as your account is active. To have your account
            deleted, email <a href="mailto:admin@fixernation.org">admin@fixernation.org</a> from
            the address on the account. Within 30 days, we delete the personal information that we
            don't have a reason below to keep, such as your profile and your settings.
          </p>
          <p>
            Some records stay after that. We keep orders, payments, refunds, seller payouts and tax
            records, with the name and address on them, for as long as tax, accounting and other
            laws require. We keep cases and bank disputes, and the terms you accepted, so that we can
            show what was agreed and what happened if an order is questioned later. Reviews of
            Fixer Market items stay up under your first name and last initial. You can ask us
            what we still hold about you, and why.
          </p>

          <h2>Your rights</h2>
          <p>
            You can see and correct your personal data at any time in your{" "}
            <Link href="/account">account settings</Link>. To get a copy of it or have it deleted,
            email us. "Data retention" above says what we have to keep. If you are in the
            European Economic Area or California, you have additional rights under GDPR and CCPA
            respectively, including the right to data portability and the right to object to
            certain processing. To exercise these rights, contact us directly.
          </p>

          <h2>Children</h2>
          <p>
            Fixer Nation is intended for users 18 years of age and older. We do not knowingly
            collect personal information from anyone under 18. If you believe a child under 18
            has created an account, contact us and we will remove it.
          </p>

          <h2>Changes to this policy</h2>
          <p>
            We may update this policy from time to time. When we make material changes, we will
            update the "Last updated" date at the top of this page and, where appropriate, notify
            you by email. Continued use of the site after changes take effect means you accept
            the updated policy.
          </p>

          <h2>Contact</h2>
          <p>
            Questions about this policy? Email us at{" "}
            <a href="mailto:admin@fixernation.org">admin@fixernation.org</a>.
          </p>
        </div>

        <div className="mt-12 flex flex-wrap gap-5 border-t border-navy/10 pt-8 text-sm">
          <Link href="/terms" className="font-semibold text-navy hover:underline">Terms of service</Link>
          <Link href="/cookie-policy" className="font-semibold text-navy hover:underline">Cookie policy</Link>
        </div>
      </div>
    </>
  );
};

PrivacyPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export default PrivacyPage;
