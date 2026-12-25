// Invitation link tokens. Only the hash is ever stored. Never log a token.
import { createHash, randomBytes } from "crypto";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

export function looksLikeInviteToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}
