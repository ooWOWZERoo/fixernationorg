// Emails to a seller when we decide about one of their listings. Same look as the seller invite.
import { build } from "./market-seller-invite";

export type ListingDecision = "approved" | "rejected" | "unpublished" | "reinstated";

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export function listingDecisionCopy(kind: ListingDecision, title: string, reason: string | null): { subject: string; heading: string; notificationTitle: string; paragraphs: string[]; button: string } {
  const why = reason ? lines(reason) : [];
  switch (kind) {
    case "approved":
      return {
        subject: "Your listing is live on Fixer Market",
        heading: "It's live",
        notificationTitle: "Your listing is live",
        paragraphs: [`"${title}" passed review and is on the shop now.`],
        button: "See your listing",
      };
    case "rejected":
      return {
        subject: "Your listing needs a few changes",
        heading: "Your listing needs changes",
        notificationTitle: "Your listing needs changes",
        paragraphs: [`We looked at "${title}" and sent it back. Here's what to fix.`, ...why, "Make the changes, save, and send it for review again when you're ready."],
        button: "Open your listing",
      };
    case "unpublished":
      return {
        subject: "A listing was taken off Fixer Market",
        heading: "We took a listing off the shop",
        notificationTitle: "A listing was taken off the shop",
        paragraphs: [`We took "${title}" off the shop.`, ...(why.length > 0 ? ["Why:", ...why] : []), "You can't put it back from your side. Contact us through the website and we'll go through it with you."],
        button: "Open your listing",
      };
    case "reinstated":
      return {
        subject: "Your listing is back on Fixer Market",
        heading: "It's back on the shop",
        notificationTitle: "Your listing is back on the shop",
        paragraphs: [`"${title}" is live again. Nothing else changed.`],
        button: "See your listing",
      };
  }
}

export function buildListingDecisionEmail(o: { kind: ListingDecision; title: string; reason: string | null; url: string }) {
  const c = listingDecisionCopy(o.kind, o.title, o.reason);
  return build({
    subject: c.subject,
    heading: c.heading,
    greeting: "Hi there,",
    paragraphs: c.paragraphs,
    button: c.button,
    url: o.url,
    footer: "You're getting this because you manage this shop on Fixer Market.",
  });
}
