// Emails about a buyer's case or a bank dispute. They say what happened and link to the case. What either side
// wrote stays on the site, and so do addresses.
import type { NoticeText } from "../market/case-text";
import { build } from "./market-seller-invite";

export function buildCaseEmail(o: { notice: NoticeText; orderId: string; simulated: boolean; to: "BUYER" | "SELLER"; url: string; button?: string }) {
  return build({
    subject: (o.simulated ? "[Simulated] " : "") + o.notice.title,
    heading: o.notice.title,
    greeting: "Hi there,",
    paragraphs: [o.notice.body, "Order number: " + o.orderId],
    button: o.button ?? "Open the case",
    url: o.url,
    footer: o.to === "BUYER" ? "You're getting this because you bought something on Fixer Market." : "You're getting this because you own this shop on Fixer Market.",
  });
}
