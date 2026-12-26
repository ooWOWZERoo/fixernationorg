import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";

export interface MarketNav {
  seller: boolean;
  orders: boolean;
  cases: boolean;
  bookings: boolean;
}
const NONE: MarketNav = { seller: false, orders: false, cases: false, bookings: false };

// One request per person per page load, shared by every nav on the page.
let asked: { userId: string; answer: Promise<MarketNav> } | null = null;

function ask(userId: string): Promise<MarketNav> {
  if (asked?.userId !== userId) {
    const answer = fetch("/api/account/seller-nav")
      .then((r): Promise<{ show?: unknown; orders?: unknown; cases?: unknown; bookings?: unknown }> => (r.ok ? r.json() : Promise.resolve({})))
      .then((j) => ({ seller: j.show === true, orders: j.orders === true, cases: j.cases === true, bookings: j.bookings === true }))
      .catch(() => NONE);
    asked = { userId, answer };
  }
  return asked.answer;
}

const within = (pathname: string, base: string) => pathname === base || pathname.startsWith(base + "/");

/** Which Fixer Market links to show. Display only: every page and API checks access itself. */
export function useMarketNav(): MarketNav {
  const { data: session } = useSession();
  const { pathname } = useRouter();
  const userId = session?.user?.id;
  const [show, setShow] = useState(NONE);
  useEffect(() => {
    if (!userId) {
      setShow(NONE);
      return;
    }
    let live = true;
    ask(userId).then((v) => { if (live) setShow(v); });
    return () => { live = false; };
  }, [userId]);
  // These pages only open for people who may see them, so there's nothing to wait for there.
  return { seller: show.seller || within(pathname, "/account/seller"), orders: show.orders || within(pathname, "/account/market-orders"), cases: show.cases || within(pathname, "/account/market-cases"), bookings: show.bookings || within(pathname, "/account/bookings") };
}
