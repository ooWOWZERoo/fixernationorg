// Seller invitation rules. Pure: no imports.

export type InviteStatusName = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export const INVITE_DAYS = 14;

export function inviteExpiry(from: Date): Date {
  return new Date(from.getTime() + INVITE_DAYS * 24 * 60 * 60 * 1000);
}

/** The status that counts right now. A stored PENDING row past its date is expired, whether or not anything has marked it yet. */
export function inviteStatus(invite: { status: InviteStatusName; expiresAt: Date | string }, now: Date): InviteStatusName {
  return invite.status === "PENDING" && new Date(invite.expiresAt).getTime() <= now.getTime() ? "EXPIRED" : invite.status;
}

const ALLOWED: Record<"accept" | "resend" | "revoke", InviteStatusName[]> = {
  accept: ["PENDING"],
  resend: ["PENDING", "EXPIRED"],
  revoke: ["PENDING"],
};

/** Takes the status from inviteStatus(), not the stored one. */
export function canDoWithInvite(action: keyof typeof ALLOWED, status: InviteStatusName): boolean {
  return ALLOWED[action].includes(status);
}
