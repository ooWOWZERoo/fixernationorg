// The one email that asks a buyer to review what they bought. It links to the review page and offers nothing in return.
import { build } from "./market-seller-invite";

export function buildReviewRequestEmail(o: { title: string; shop: string; service: boolean; closesOn: string; simulated: boolean; url: string }) {
  return build({
    subject: (o.simulated ? "[Simulated] " : "") + "Tell other buyers how it went",
    heading: "Tell other buyers how it went",
    greeting: "Hi there,",
    paragraphs: [
      "You " + (o.service ? "booked " : "bought ") + o.title + " from " + o.shop + ". If you'd like to write a review, you can do it until " + o.closesOn + ".",
      "It's up to you, and it takes a minute. This is the only time we'll ask.",
    ],
    button: "Write a review",
    url: o.url,
    footer: "You're getting this because you bought something on Fixer Market.",
  });
}
