// What a seller has left to do before selling, worked out from stored fields.
// Pure: no imports.

export type ConnectState = "not_started" | "details_needed" | "in_review" | "ready";

export interface ConnectFields {
  stripeAccountId: string | null;
  stripeDetailsSubmitted: boolean;
  stripeTransfersActive: boolean;
  stripeRequirementsDue: unknown;
  stripeSyncedAt: Date | string | null;
  stripeSimulated: boolean;
}

/** Safe to send to anyone on the team: no Stripe account id and no raw Stripe codes. */
export interface ConnectView {
  state: ConnectState;
  detailsSubmitted: boolean;
  payoutsReady: boolean;
  needs: string[];
  syncedAt: string | null;
  simulated: boolean;
}

export function requirementList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

const LABELS: [RegExp, string][] = [
  [/external_account/, "A bank account for payouts"],
  [/verification/, "An identity or business document"],
  [/tos_acceptance/, "Stripe's terms of service"],
  [/ssn|id_number|tax_id/, "A tax or ID number"],
  [/\.dob\b/, "A date of birth"],
  [/address/, "An address"],
  [/\b(email|phone)\b/, "Contact details"],
  [/business_profile/, "Details about the business"],
];

/** Stripe's field codes as short plain labels, without repeats. */
export function requirementLabels(value: unknown): string[] {
  const labels = requirementList(value).map((code) => LABELS.find(([re]) => re.test(code))?.[1] ?? "More details about you or the business");
  return [...new Set(labels)];
}

export function connectView(s: ConnectFields): ConnectView {
  const needs = requirementLabels(s.stripeRequirementsDue);
  const payoutsReady = !!s.stripeAccountId && s.stripeDetailsSubmitted && s.stripeTransfersActive;
  const state: ConnectState = !s.stripeAccountId
    ? "not_started"
    : payoutsReady
      ? "ready"
      : !s.stripeDetailsSubmitted || needs.length > 0
        ? "details_needed"
        : "in_review";
  return {
    state,
    detailsSubmitted: s.stripeDetailsSubmitted,
    payoutsReady,
    needs,
    syncedAt: s.stripeSyncedAt ? new Date(s.stripeSyncedAt).toISOString() : null,
    simulated: s.stripeSimulated,
  };
}

export type AgreementState = "none_published" | "to_sign" | "new_version" | "signed";

/** Only the version published now counts. An older signature has to be renewed. */
export function agreementState(acceptedVersion: number | null, publishedVersion: number | null): AgreementState {
  if (publishedVersion === null) return "none_published";
  if (acceptedVersion === publishedVersion) return "signed";
  return acceptedVersion === null ? "to_sign" : "new_version";
}

export function readyToList(input: { status: string; agreement: AgreementState; connect: ConnectState }): boolean {
  return input.status === "ACTIVE" && input.agreement === "signed" && input.connect === "ready";
}
