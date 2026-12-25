// Seller invitations: an admin invites someone by email. A person with an
// account becomes a draft seller right away. Anyone else gets a link that
// creates their account and seller together when they accept.
//
// Accepting works whether or not the marketplace is switched on, so a tester
// with a valid link is never locked out. The seller pages still follow the switch.
import { randomBytes } from "crypto";
import type { Seller, SellerInvitation, User } from "@prisma/client";
import { enrollInJourneys } from "@/lib/automation";
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { buildSellerAddedEmail, buildSellerInviteEmail } from "@/lib/emails/market-seller-invite";
import { createNotification } from "@/lib/notifications";
import { siteOrigin } from "@/lib/site-origin";
import { findAccount, uniqueConflict } from "./admin-api";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { errorKind } from "./connect-errors";
import { createSellerTx, freeSellerSlug } from "./create-seller";
import { MarketRuleError } from "./errors";
import { INVITE_DAYS, canDoWithInvite, inviteExpiry, inviteStatus } from "./invite-rules";
import { hashInviteToken, looksLikeInviteToken, newInviteToken } from "./invite-token";
import type { SellerInviteInput } from "./seller-input";

const RESOURCE = "SellerInvitation";
const OWNS_SELLER = "That person already owns a seller account. Each person can own one.";
const alreadyOpen = () => new MarketRuleError("invite_open", "There's already an open invitation for that email. Resend or revoke that one instead.");
const notFound = () => new MarketRuleError("invite_not_found", "That invitation doesn't exist.", 404);
const changed = () => new MarketRuleError("invite_changed", "Someone else just changed this invitation. Reload and try again.");

/** Sends after the change is saved. A mail problem never undoes it; the admin still has the link. Never logs the message. */
async function deliver(to: string, email: { subject: string; html: string; text: string }): Promise<boolean> {
  try {
    await sendTransactionalEmail({ to, ...email });
    return true;
  } catch (err) {
    console.error("[market] seller email failed:", errorKind(err));
    return false;
  }
}

async function sendInvite(invite: SellerInvitation, token: string): Promise<{ inviteUrl: string; emailSent: boolean }> {
  const inviteUrl = siteOrigin() + "/market/invite/" + token;
  const emailSent = await deliver(invite.email, buildSellerInviteEmail({ displayName: invite.displayName, email: invite.email, url: inviteUrl, days: INVITE_DAYS }));
  return { inviteUrl, emailSent };
}

export type InviteResult =
  | { kind: "seller"; seller: Seller; emailSent: boolean }
  /** inviteUrl holds the only copy of the token. Show it once and never store it. */
  | { kind: "invitation"; invitation: SellerInvitation; inviteUrl: string; emailSent: boolean };

export async function inviteSeller(input: SellerInviteInput, adminId: string, by: AuditBy): Promise<InviteResult> {
  const account = await findAccount({ email: input.email });
  if (account) {
    const owner = await db.user.findUniqueOrThrow({ where: { id: account.id }, select: { id: true, name: true, email: true } });
    const seller = await addSeller({ ...input, ownerUserId: owner.id, createdByAdminId: adminId }, by);
    const emailSent = await deliver(owner.email, buildSellerAddedEmail({ name: owner.name, displayName: seller.displayName, url: siteOrigin() + "/account/seller" }));
    await createNotification(owner.id, "MARKET_SELLER_ADDED", "You're set up as a seller", `Your shop, ${seller.displayName}, is ready to finish setting up.`, "/account/seller");
    return { kind: "seller", seller, emailSent };
  }

  const { token, tokenHash } = newInviteToken();
  const now = new Date();
  let invitation: SellerInvitation;
  try {
    invitation = await db.$transaction(async (tx) => {
      await tx.sellerInvitation.updateMany({ where: { email: input.email, status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED" } });
      const row = await tx.sellerInvitation.create({ data: { ...input, tokenHash, expiresAt: inviteExpiry(now), sentAt: now, invitedByAdminId: adminId } });
      await marketAuditTx(tx, "market.seller.invited", { ...by, resource: RESOURCE, resourceId: row.id, metadata: { tier: row.tier, isTest: row.isTest, expiresAt: row.expiresAt } });
      return row;
    });
  } catch (err) {
    if (uniqueConflict(err) !== null) throw alreadyOpen();
    throw err;
  }
  return { kind: "invitation", invitation, ...(await sendInvite(invitation, token)) };
}

async function addSeller(input: SellerInviteInput & { ownerUserId: string; createdByAdminId: string }, by: AuditBy): Promise<Seller> {
  const { displayName, tier, isTest, ownerUserId, createdByAdminId } = input;
  return retryOnSlugClash(() =>
    db.$transaction(async (tx) => createSellerTx(tx, { displayName, tier, isTest, ownerUserId, createdByAdminId, slug: await freeSellerSlug(displayName, tx) }, by, { via: "invite" })),
  );
}

/** A clash aborts the whole transaction, so the whole transaction runs again. */
async function retryOnSlugClash<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const conflict = uniqueConflict(err);
      if (conflict === null) throw err;
      if (conflict.includes("slug") && attempt < 3) continue;
      if (conflict.includes("ownerUserId")) throw new MarketRuleError("owns_seller", OWNS_SELLER);
      throw new MarketRuleError("conflict", "That clashed with another change. Reload and try again.");
    }
  }
}

/** A new link and a fresh 14 days. The old link stops working at once, because only the new hash is stored. */
export async function resendInvite(id: string, by: AuditBy): Promise<{ invitation: SellerInvitation; inviteUrl: string; emailSent: boolean }> {
  const before = await db.sellerInvitation.findUnique({ where: { id } });
  if (!before) throw notFound();
  const now = new Date();
  const status = inviteStatus(before, now);
  if (!canDoWithInvite("resend", status)) throw new MarketRuleError("invite_closed", `This invitation was ${status.toLowerCase()}, so it can't be sent again.`);
  const { token, tokenHash } = newInviteToken();
  let invitation: SellerInvitation;
  try {
    invitation = await db.$transaction(async (tx) => {
      const { count } = await tx.sellerInvitation.updateMany({
        where: { id, status: before.status, tokenHash: before.tokenHash },
        data: { tokenHash, status: "PENDING", expiresAt: inviteExpiry(now), sentAt: now },
      });
      if (count === 0) throw changed();
      const row = await tx.sellerInvitation.findUniqueOrThrow({ where: { id } });
      await marketAuditTx(tx, "market.seller.invite_resent", { ...by, resource: RESOURCE, resourceId: id, metadata: { from: status, isTest: row.isTest, expiresAt: row.expiresAt } });
      return row;
    });
  } catch (err) {
    if (uniqueConflict(err) !== null) throw alreadyOpen();
    throw err;
  }
  return { invitation, ...(await sendInvite(invitation, token)) };
}

export async function revokeInvite(id: string, by: AuditBy): Promise<void> {
  const before = await db.sellerInvitation.findUnique({ where: { id } });
  if (!before) throw notFound();
  const now = new Date();
  const status = inviteStatus(before, now);
  if (!canDoWithInvite("revoke", status)) throw new MarketRuleError("invite_closed", `This invitation is already ${status.toLowerCase()}.`);
  await db.$transaction(async (tx) => {
    const { count } = await tx.sellerInvitation.updateMany({ where: { id, status: "PENDING", tokenHash: before.tokenHash }, data: { status: "REVOKED", revokedAt: now } });
    if (count === 0) throw changed();
    await marketAuditTx(tx, "market.seller.invite_revoked", { ...by, resource: RESOURCE, resourceId: id, metadata: { isTest: before.isTest } });
  });
}

export type Visitor = { id: string; email: string | null } | null;

/** What the person holding the link can do. */
export type InviteView =
  | { state: "invalid" | "expired" | "revoked" | "used" }
  /** Accepted, but the new account still has no password. */
  | { state: "finish_password"; email: string }
  /** Signed in as somebody else. */
  | { state: "wrong_account"; email: string; signedInAs: string | null }
  /** The invited email has an account, so its owner has to sign in first. */
  | { state: "sign_in"; email: string }
  | { state: "owns_seller" }
  | { state: "ready"; email: string; displayName: string; newAccount: boolean };

type Found = { view: InviteView; invite: SellerInvitation | null; account: Pick<User, "id"> | null };

async function look(token: unknown, visitor: Visitor, now: Date): Promise<Found> {
  const none = (state: "invalid" | "expired" | "revoked" | "used"): Found => ({ view: { state }, invite: null, account: null });
  if (!looksLikeInviteToken(token)) return none("invalid");
  const invite = await db.sellerInvitation.findUnique({ where: { tokenHash: hashInviteToken(token) } });
  if (!invite) return none("invalid");
  const { email, displayName } = invite;
  const status = inviteStatus(invite, now);
  if (status === "EXPIRED") return none("expired");
  if (status === "REVOKED") return none("revoked");
  if (status === "ACCEPTED") {
    // Someone who closed the tab before choosing a password would otherwise be stuck: "forgot password" ignores accounts without one.
    const user = invite.acceptedByUserId ? await db.user.findUnique({ where: { id: invite.acceptedByUserId }, select: { id: true, email: true, passwordHash: true } }) : null;
    const canFinish = !!user && user.email === email && user.passwordHash === null && invite.expiresAt.getTime() > now.getTime();
    return canFinish ? { view: { state: "finish_password", email }, invite, account: { id: user.id } } : none("used");
  }
  const account = await findAccount({ email });
  if (visitor && visitor.id !== account?.id) return { view: { state: "wrong_account", email, signedInAs: visitor.email }, invite, account };
  if (account && !visitor) return { view: { state: "sign_in", email }, invite, account };
  if (account && (await db.seller.findUnique({ where: { ownerUserId: account.id }, select: { id: true } }))) return { view: { state: "owns_seller" }, invite, account };
  return { view: { state: "ready", email, displayName, newAccount: !account }, invite, account };
}

export async function viewInvite(token: unknown, visitor: Visitor): Promise<InviteView> {
  return (await look(token, visitor, new Date())).view;
}

const REFUSED: Record<Exclude<InviteView["state"], "ready" | "finish_password">, [status: number, message: string]> = {
  invalid: [404, "This invitation link isn't valid."],
  expired: [410, "This invitation has expired. Ask us for a new one."],
  revoked: [410, "This invitation was withdrawn. Ask us if you think that's a mistake."],
  used: [409, "This invitation has already been used. Sign in to carry on."],
  wrong_account: [403, "This invitation is for a different email address."],
  sign_in: [401, "Sign in with the invited email address first."],
  owns_seller: [409, "You already have a seller account. Each person can own one."],
};

const RESET_MS = 60 * 60 * 1000;

/**
 * Accepts an invitation. A new account is created without a password, and the
 * caller gets a one-time token for the site's own reset-password page, so this
 * code never sees a password.
 */
export async function acceptInvite(token: string, name: string | undefined, visitor: Visitor, ip: string | null): Promise<{ resetToken: string | null }> {
  const now = new Date();
  const { view, invite, account } = await look(token, visitor, now);
  if (view.state !== "ready" && view.state !== "finish_password") {
    const [status, message] = REFUSED[view.state];
    throw new MarketRuleError("invite_" + view.state, message, status);
  }
  if (!invite) throw notFound();
  const resetToken = account && view.state === "ready" ? null : randomBytes(32).toString("hex");
  const identifier = "reset:" + invite.email;

  if (view.state === "finish_password") {
    await db.$transaction(async (tx) => {
      await tx.verificationToken.deleteMany({ where: { identifier } });
      await tx.verificationToken.create({ data: { identifier, token: resetToken!, expires: new Date(now.getTime() + RESET_MS) } });
    });
    return { resetToken };
  }
  if (!account && !name) throw new MarketRuleError("name_needed", "Enter your name.", 400);

  const userId = await retryOnSlugClash(() =>
    db.$transaction(async (tx) => {
      // Claiming first means two clicks, or a resend or revoke at the same moment, can't both win.
      const { count } = await tx.sellerInvitation.updateMany({
        where: { id: invite.id, status: "PENDING", tokenHash: invite.tokenHash, expiresAt: { gt: now } },
        data: { status: "ACCEPTED", acceptedAt: now },
      });
      if (count === 0) throw new MarketRuleError("invite_changed", "This invitation just changed. Reload the page to see where it stands.");
      // Marked verified, the same as accounts made from an application invite. Sign-in needs it.
      const ownerUserId = account?.id ?? (await tx.user.create({ data: { email: invite.email, name, emailVerified: now }, select: { id: true } })).id;
      if (resetToken) await tx.verificationToken.create({ data: { identifier, token: resetToken, expires: new Date(now.getTime() + RESET_MS) } });
      const by: AuditBy = { actor: { id: ownerUserId, email: invite.email }, ip };
      const seller = await createSellerTx(tx, {
        displayName: invite.displayName, tier: invite.tier, isTest: invite.isTest, ownerUserId,
        createdByAdminId: invite.invitedByAdminId, slug: await freeSellerSlug(invite.displayName, tx),
      }, by, { via: "invite", invitationId: invite.id });
      await tx.sellerInvitation.update({ where: { id: invite.id }, data: { acceptedByUserId: ownerUserId, sellerId: seller.id } });
      await marketAuditTx(tx, "market.seller.invite_accepted", {
        ...by, resource: RESOURCE, resourceId: invite.id,
        metadata: { sellerId: seller.id, userId: ownerUserId, newAccount: !account, isTest: invite.isTest },
      });
      return ownerUserId;
    }),
  );
  if (!account) enrollInJourneys({ trigger: "SIGNUP", userId }).catch(() => {});
  return { resetToken };
}
