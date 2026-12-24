import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";

// One request per person per page load, shared by every nav on the page.
let asked: { userId: string; answer: Promise<boolean> } | null = null;

function ask(userId: string): Promise<boolean> {
  if (asked?.userId !== userId) {
    const answer = fetch("/api/account/seller-nav")
      .then((r) => (r.ok ? r.json() : { show: false }))
      .then((j) => j.show === true)
      .catch(() => false);
    asked = { userId, answer };
  }
  return asked.answer;
}

/** Whether to show the Seller link. Display only: every seller page and API checks access itself. */
export function useShowSeller(): boolean {
  const { data: session } = useSession();
  const { pathname } = useRouter();
  const userId = session?.user?.id;
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!userId) {
      setShow(false);
      return;
    }
    let live = true;
    ask(userId).then((v) => { if (live) setShow(v); });
    return () => { live = false; };
  }, [userId]);
  // Seller pages only open for team members, so there's nothing to wait for there.
  return show || pathname === "/account/seller" || pathname.startsWith("/account/seller/");
}
