import Head from "next/head";
import Link from "next/link";
import { SiteLayout } from "@/components/layout/SiteLayout";
import type { NextPageWithLayout } from "@/types/next";

const CookiePolicyPage: NextPageWithLayout = () => {
  return (
    <>
      <Head>
        <title>Cookie Policy — Fixer Nation</title>
        <meta name="description" content="What cookies Fixer Nation uses and how to control them." />
      </Head>

      <div className="w-full px-6 py-16 lg:px-8">
        <div className="mb-10">
          <span className="text-xs font-extrabold uppercase tracking-[0.08em] text-ink-soft">Legal</span>
          <h1 className="mt-2 text-4xl font-extrabold text-navy">Cookie policy</h1>
          <p className="mt-3 text-sm text-ink-soft">Last updated: December 24, 2026</p>
        </div>

        <div className="prose-legal">
          <p>
            Cookies are small text files that a website stores on your device when you visit.
            This page explains what cookies fixernation.org uses, why, and how you can control
            them.
          </p>

          <h2>Cookies we use</h2>

          <h3>Session cookies (required)</h3>
          <p>
            We use a session cookie to keep you signed in while you browse. Without it, you
            would be logged out every time you navigate to a new page. This cookie is set by
            next-auth, our authentication library, and is deleted when you sign out or close
            your browser (depending on your browser settings).
          </p>
          <p>
            We also set a short-lived CSRF token cookie used to protect forms from cross-site
            request forgery attacks.
          </p>
          <p>
            These cookies are strictly necessary to run the site. You cannot opt out of them
            and continue using features that require an account.
          </p>

          <h3>Stripe cookies (payments only)</h3>
          <p>
            When you go through the checkout process, Stripe sets cookies to detect fraud and
            keep your checkout session intact. These cookies are only active during the payment
            flow and are governed by{" "}
            <a href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer">
              Stripe's privacy policy
            </a>
            .
          </p>

          <h3>Analytics cookies (only if you say yes)</h3>
          <p>
            If you choose Allow analytics, we set two cookies so we can count visits without
            knowing who you are.
          </p>
          <ul>
            <li><strong>fn_vid</strong> is a random code that lets us tell a new visit from a returning one. It lasts up to 13 months.</li>
            <li><strong>fn_sid</strong> marks a single visit. It lasts 30 minutes after your last activity.</li>
          </ul>
          <p>
            We also save your choice in a cookie called <strong>fn_consent</strong>. It lasts about six
            months, then we ask again.
          </p>
          <p>
            The two analytics cookies above are our own. We do not share them with an advertising
            or analytics company. If you choose Allow analytics, we also use Metricool to count
            visits to our public pages. Metricool does not set any cookies on your device. It gets
            the address of the page you are viewing, the page you came from, your screen size and
            your IP address. If you choose No thanks, or your browser sends a Global Privacy
            Control signal, nothing goes to Metricool and we set neither analytics cookie. You can
            change your mind anytime with Privacy choices at the bottom of any page. Choosing No
            thanks removes the analytics cookies.
          </p>

          <h2>What we do not do</h2>
          <p>
            We do not use advertising cookies, retargeting pixels, or third-party tracking
            networks. We do not sell cookie data or share it with advertisers. The analytics we
            run is our own.
          </p>

          <h2>How to control cookies</h2>
          <p>
            All major browsers let you view, delete, and block cookies in their settings. Keep
            in mind that blocking session cookies will prevent you from signing in. Here are
            direct links to cookie settings for common browsers:
          </p>
          <ul>
            <li>
              <a href="https://support.google.com/chrome/answer/95647" target="_blank" rel="noopener noreferrer">
                Google Chrome
              </a>
            </li>
            <li>
              <a href="https://support.mozilla.org/en-US/kb/cookies-information-websites-store-on-your-computer" target="_blank" rel="noopener noreferrer">
                Mozilla Firefox
              </a>
            </li>
            <li>
              <a href="https://support.apple.com/guide/safari/manage-cookies-sfri11471/mac" target="_blank" rel="noopener noreferrer">
                Apple Safari
              </a>
            </li>
            <li>
              <a href="https://support.microsoft.com/en-us/windows/delete-and-manage-cookies" target="_blank" rel="noopener noreferrer">
                Microsoft Edge
              </a>
            </li>
          </ul>

          <h2>Changes to this policy</h2>
          <p>
            If we start using new cookies or change how we use existing ones, we will update
            this page and the "Last updated" date above.
          </p>

          <h2>Contact</h2>
          <p>
            Questions about cookies? Email us at{" "}
            <a href="mailto:admin@fixernation.org">admin@fixernation.org</a>.
          </p>
        </div>

        <div className="mt-12 flex flex-wrap gap-5 border-t border-navy/10 pt-8 text-sm">
          <Link href="/privacy" className="font-semibold text-navy hover:underline">Privacy policy</Link>
          <Link href="/terms" className="font-semibold text-navy hover:underline">Terms of service</Link>
        </div>
      </div>
    </>
  );
};

CookiePolicyPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export default CookiePolicyPage;
