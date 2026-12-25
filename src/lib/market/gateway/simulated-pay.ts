// Pays a simulated checkout. It only changes what the simulated Stripe would
// answer. The normal code then asks it, just as it asks the real one.
import { MarketError, SimulatedNotFoundError } from "../errors";
import { SIM_KEY_PREFIX, simId, type SimStore, type StoredFees, type StoredSession } from "./simulated-core";
import type { ChargeInfo } from "./types";

export interface SimulatedPayment {
  paymentIntentId: string;
  chargeId: string;
  amountCents: number;
}

/** Stripe's usual card price: 2.9% plus 30 cents. */
export const simulatedFeeCents = (amountCents: number): number => Math.floor((amountCents * 290 + 5_000) / 10_000) + 30;

type Store = Pick<SimStore, "get" | "set">;

async function read<T>(store: Store, id: string): Promise<T> {
  const raw = await store.get(SIM_KEY_PREFIX + id);
  if (!raw) throw new SimulatedNotFoundError(id);
  return JSON.parse(raw) as T;
}

const write = (store: Store, id: string, value: unknown): Promise<void> => store.set(SIM_KEY_PREFIX + id, JSON.stringify(value));

/**
 * `evenIfEnded` is for trying out a payment that comes in late. Paying twice
 * gives the first answer back.
 */
export async function paySimulatedSession(store: Store, a: { sessionId: string; transferGroup: string; feePending?: boolean; evenIfEnded?: boolean; now?: number }): Promise<SimulatedPayment> {
  const session = await read<StoredSession>(store, a.sessionId);
  const amountCents = session.amountTotalCents ?? 0;
  const paymentIntentId = simId("pi", a.sessionId);
  const chargeId = simId("ch", a.sessionId);
  if (session.paymentStatus === "paid") return { paymentIntentId, chargeId, amountCents };
  const ended = session.status !== "open" || (a.now ?? Date.now()) / 1000 >= session.expiresAt;
  if (ended && !a.evenIfEnded) throw new MarketError("simulated_session_not_open", "This checkout has ended, so it can't be paid.");
  const feeCents = a.feePending ? null : simulatedFeeCents(amountCents);
  const charge: ChargeInfo = { id: chargeId, paymentIntentId, transferGroup: a.transferGroup };
  const fees: StoredFees = { paymentIntentId, chargeId, amountCents, feeCents, netCents: feeCents === null ? null : amountCents - feeCents };
  await write(store, chargeId, charge);
  await write(store, paymentIntentId, fees);
  await write(store, a.sessionId, { ...session, status: "complete", paymentStatus: "paid", url: null, paymentIntentId, latestChargeId: chargeId } satisfies StoredSession);
  return { paymentIntentId, chargeId, amountCents };
}

/** What Stripe does within the hour: the fee becomes known. False when it already was. */
export async function reportSimulatedFee(store: Store, paymentIntentId: string): Promise<boolean> {
  const fees = await read<StoredFees>(store, paymentIntentId);
  if (fees.feeCents !== null) return false;
  const amountCents = fees.amountCents ?? 0;
  const feeCents = simulatedFeeCents(amountCents);
  await write(store, paymentIntentId, { ...fees, feeCents, netCents: amountCents - feeCents } satisfies StoredFees);
  return true;
}
