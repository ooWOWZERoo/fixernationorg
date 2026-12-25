// Emails to a seller about a license or insurance check. Same look as the listing decision emails.
import { build } from "./market-seller-invite";

export type CredentialNotice = "verified" | "rejected" | "revoked" | "expired" | "expiring_30" | "expiring_7";

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export function credentialNoticeCopy(kind: CredentialNotice, what: string, note: string | null): { subject: string; heading: string; notificationTitle: string; paragraphs: string[]; button: string } {
  const why = note ? lines(note) : [];
  switch (kind) {
    case "verified":
      return {
        subject: "Your " + what + " was checked",
        heading: "Your " + what + " was checked",
        notificationTitle: "Your " + what + " was checked",
        paragraphs: ["We looked up your " + what + " and it checks out. A badge now shows on your shop page and on your service listings until it expires."],
        button: "See your credentials",
      };
    case "rejected":
      return {
        subject: "We couldn't check your " + what,
        heading: "We couldn't check your " + what,
        notificationTitle: "We couldn't check your " + what,
        paragraphs: ["We weren't able to confirm the " + what + " you sent.", ...(why.length > 0 ? ["What we found:", ...why] : []), "You can send it again with the right details."],
        button: "Open your credentials",
      };
    case "revoked":
      return {
        subject: "Your " + what + " badge was taken off",
        heading: "Your " + what + " badge was taken off",
        notificationTitle: "Your " + what + " badge was taken off",
        paragraphs: ["We took the badge for your " + what + " off your shop.", ...(why.length > 0 ? ["Why:", ...why] : []), "If this is a mistake, send the details again and we'll look at it."],
        button: "Open your credentials",
      };
    case "expired":
      return {
        subject: "Your " + what + " badge has expired",
        heading: "Your " + what + " badge has expired",
        notificationTitle: "Your " + what + " badge has expired",
        paragraphs: ["The date on your " + what + " has passed, so the badge is off your shop. Send the renewed details and we'll check them."],
        button: "Send a renewal",
      };
    case "expiring_30":
      return {
        subject: "Your " + what + " runs out in about a month",
        heading: "Your " + what + " runs out soon",
        notificationTitle: "Your " + what + " runs out within 30 days",
        paragraphs: ["Your " + what + " is due to run out within 30 days. Send the renewed details in good time so the badge doesn't drop off."],
        button: "Send a renewal",
      };
    case "expiring_7":
      return {
        subject: "Your " + what + " runs out within a week",
        heading: "Your " + what + " runs out this week",
        notificationTitle: "Your " + what + " runs out within 7 days",
        paragraphs: ["Your " + what + " runs out within the next 7 days. After that the badge comes off your shop. Send the renewed details now."],
        button: "Send a renewal",
      };
  }
}

export function buildCredentialEmail(o: { kind: CredentialNotice; what: string; note: string | null; url: string }) {
  const c = credentialNoticeCopy(o.kind, o.what, o.note);
  return build({
    subject: c.subject,
    heading: c.heading,
    greeting: "Hi there,",
    paragraphs: c.paragraphs,
    button: c.button,
    url: o.url,
    footer: "You're getting this because you own a shop on Fixer Market.",
  });
}
