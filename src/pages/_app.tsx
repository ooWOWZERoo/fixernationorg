import { CartProvider } from "@/components/cart/CartProvider";
import { useEffect } from "react";
import type { AppProps } from "next/app";
import type { NextComponentType, NextPageContext } from "next";
import { SessionProvider } from "next-auth/react";
import Head from "next/head";
import { useRouter } from "next/router";
import { adminPageTitle } from "@/lib/admin-titles";
import { AnalyticsProvider } from "@/components/analytics/AnalyticsProvider";
import { MetricoolTracker } from "@/components/analytics/MetricoolTracker";
import "../styles/globals.css";
import "@xyflow/react/dist/style.css";

type NextPageWithLayout = NextComponentType<NextPageContext, unknown, Record<string, unknown>> & {
  getLayout?: (page: React.ReactElement) => React.ReactNode;
};

type AppPropsWithLayout = AppProps & {
  Component: NextPageWithLayout;
};

export default function App({ Component, pageProps: { session, ...pageProps } }: AppPropsWithLayout) {
  const getLayout = Component.getLayout ?? ((page: React.ReactElement) => page);
  const router = useRouter();
  // Default tab title for admin pages; a page that sets its own <title> renders after this and wins.
  const adminTitle = adminPageTitle(router.pathname);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  return (
    <SessionProvider session={session}>
      <CartProvider>
      <div className="font-sans">
        <Head>
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          {adminTitle && <title>{adminTitle}</title>}
        </Head>
        {getLayout(<Component {...pageProps} />)}
        <AnalyticsProvider />
        <MetricoolTracker />
      </div>
    </CartProvider>
    </SessionProvider>
  );
}

