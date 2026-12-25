import type { Seller } from "@prisma/client";
import { db } from "@/lib/db";
import { sellerChecklist, type ChecklistStep } from "./checklist";
import { isSimulatedGateway } from "./connect";
import { latestSellerAgreement } from "./documents";
import { agreementState, connectView } from "./onboarding";

/**
 * Loads what the checklist needs. The signed version comes from the seller row,
 * which is saved with each MarketDocumentAcceptance and is what the submit API checks.
 */
export async function loadChecklist(seller: Seller): Promise<{ steps: ChecklistStep[]; agreement: Awaited<ReturnType<typeof latestSellerAgreement>>; simulatedMode: boolean }> {
  const count = (where: object) => db.marketListing.count({ where: { sellerId: seller.id, ...where } });
  const [agreement, simulatedMode, total, inReview, rejected, everApproved] = await Promise.all([
    latestSellerAgreement(),
    isSimulatedGateway(),
    count({}),
    count({ status: "PENDING_REVIEW" }),
    count({ status: "REJECTED" }),
    count({ OR: [{ status: "APPROVED" }, { publishedAt: { not: null } }] }),
  ]);
  const steps = sellerChecklist({
    status: seller.status,
    agreement: agreementState(seller.agreementAcceptedVersion, agreement?.version ?? null),
    connect: connectView(seller).state,
    accountUnusable: seller.stripeSimulated && !simulatedMode,
    listings: { total, inReview, rejected, everApproved },
  });
  return { steps, agreement, simulatedMode };
}
