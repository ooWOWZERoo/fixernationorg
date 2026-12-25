// Whether the owner has opened credential checking, and for which kinds.
import { db } from "@/lib/db";
import { CREDENTIAL_KINDS, type CredentialKind } from "./credential-rules";
import { getPolicy } from "./policy";

export type CredentialPolicy =
  | { open: true; kinds: CredentialKind[]; expiryRule: "admin_sets_date" | "issuer_date_required" }
  | { open: false; message: string };

/** Credentials stay closed until a Super Admin has set which kinds exist and how they expire. The message is for admins. */
export async function loadCredentialPolicy(client: Parameters<typeof getPolicy>[1] = db): Promise<CredentialPolicy> {
  const [types, rule] = await Promise.all([getPolicy("badges.types", client), getPolicy("badges.expiryRule", client)]);
  if (!types.configured || !rule.configured || !Array.isArray(types.value) || (rule.value !== "admin_sets_date" && rule.value !== "issuer_date_required")) {
    return { open: false, message: "Credential checking isn't open yet. A Super Admin opens it under Policy." };
  }
  return { open: true, kinds: CREDENTIAL_KINDS.filter((k) => (types.value as string[]).includes(k)), expiryRule: rule.value };
}

/** The kinds in this list that no seller can send right now. */
export async function closedKinds(kinds: readonly CredentialKind[], client?: Parameters<typeof getPolicy>[1]): Promise<CredentialKind[]> {
  if (kinds.length === 0) return [];
  const policy = await loadCredentialPolicy(client);
  return kinds.filter((k) => !policy.open || !policy.kinds.includes(k));
}
