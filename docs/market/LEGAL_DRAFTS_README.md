# Fixer Market legal drafts: read this first

| File | What it is |
|---|---|
| `SELLER_AGREEMENT_DRAFT.md` | The contract each shop's owner signs before selling |
| `BUYER_TERMS_DRAFT.md` | The terms a buyer accepts at checkout or when booking |
| `BUYER_PROTECTION_DRAFT.md` | The policy for cases and refunds, shown at `/market/protection` |

`PROHIBITED_ITEMS_POLICY.md` is a fourth document. It's published on the same page, under its own tab, and shown at `/market/prohibited-items`. The text to paste is in `docs/market/final`.

Each file in the table has notes for you above and below the "PUBLISHED TEXT" lines. Only the text between them goes on the site, as plain text. It includes the line "DRAFT, not counsel reviewed." While that line is there, production won't publish the document. Taking it out is your decision, and it's the last step.

## How to publish

The quick way: use the texts in `docs/market/final`, where each blank is a marker filled from "Document values" on the Agreements page. See the README there. The steps below are for these drafts.

1. Fill in every placeholder below and read each file against your current settings (listed at the end of each file).
2. Go to Admin, Marketplace, Agreements (`/admin/market/documents`) and pick the tab: Seller agreement, Buyer terms, Buyer protection or Prohibited Items Policy.
3. Press "Write the first version" or "Write a new version". Enter the title and paste only the text between the two lines.
4. Press "Save as draft", then "Read" to check how it looks.
5. When you're ready to go live, make a version without the DRAFT line and save it.
6. A Super Admin presses "Publish", then "Publish this version". A published version can't be edited. To fix or roll back, publish a new version with the right text.
7. Shop owners must sign a new seller agreement before they can send in more listings. Buyers see new terms at their next checkout.

## Placeholders to fill (22)

- **Seller agreement (12):** 1.1 legal name, 4.6 Prohibited Items Policy, 11.5 days a shop may keep addresses, 14.5 notice to end the agreement, 14.7 longest hold, and money owed to a shop that was suspended when it closed, 16.3 liability cap, 17.2 dispute process, 17.3 governing law, 17.4 venue, 18.1 notice of changes, 18.4 legal notice address, 19 effective date
- **Buyer terms (8):** 1.1 legal name, 12.3 Prohibited Items Policy, 15.4 liability cap, 16.2 dispute process, 16.3 governing law, 16.4 venue, 17.3 legal notice address, 18 effective date
- **Buyer protection (2):** 3.1 Prohibited Items Policy, 12 effective date

## Choices only you can make

- Governing law and venue. The site's own terms already say New York.
- Courts or arbitration, and whether to add a class action waiver. Sample wording is in the notes, switched off.
- The liability cap. The site's own terms use what the person paid in the last 12 months.
- The longest time a hold can last. There is no limit today. Set "Old payout holds" on the Marketplace page to get a list of the ones to look at again.
- What happens to money owed to a shop that was suspended when it closed. It stays with us until you decide. A shop that closes while it isn't suspended gets its last payouts as usual.

## Risk

These drafts follow common marketplace practice and what our code does today. They aren't legal advice, and no lawyer has read them. You decided not to engage counsel, and that risk is logged as B6 in `APPROVED_RULES.md`. The parts most likely to cause trouble are:

- sales tax and marketplace facilitator duties, state by state
- state consumer protection, refund and home-service cancellation laws
- the INFORM Consumers Act (we only built an admin warning)
- indemnity and liability limits
- arbitration, if you turn it on
- licensing of service providers
- privacy law. `/privacy` now covers Fixer Market, but no lawyer has read it, and how long we keep order records isn't decided (decision 74)

Even one hour with an attorney on those sections is the cheapest way to lower the risk.
