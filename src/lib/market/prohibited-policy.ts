// The categories in the Prohibited and Restricted Items Policy, in the words sellers see on the listing form.
// The full text is docs/market/PROHIBITED_ITEMS_POLICY.md and uses the same titles in the same order (a unit test
// checks). The words that flag a listing are in prohibited-rules.ts, which sellers' pages don't load.
// Pure: no imports.

/** Change this with every edit to the categories or the rules. It goes in the audit log next to the rules that matched. */
export const RULE_LIST_VERSION = "2026-12-26.1";

export const POLICY_NAME = "Prohibited and Restricted Items Policy";
/** Where sellers can read the full policy. Null until the owner publishes it somewhere, and then the name isn't a link. */
export const POLICY_URL: string | null = null;

export type Severity = "PROHIBITED" | "RESTRICTED";
export const SEVERITY_LABEL: Record<Severity, string> = { PROHIBITED: "Never allowed", RESTRICTED: "Allowed with conditions" };

export interface PolicyCategory {
  id: string;
  title: string;
  /** One or two sentences for the seller. */
  summary: string;
  /** What the category holds: things that are never allowed, things that need conditions, or both. */
  severity: Severity | "BOTH";
}

export const POLICY_CATEGORIES = [
  { id: "weapons", title: "Weapons, ammunition, explosives and fireworks", severity: "BOTH", summary: "No guns, gun parts, ammunition, explosives or fireworks. Hunting knives, swords and bows need our OK first." },
  { id: "drugs", title: "Drugs, cannabis, CBD and kratom", severity: "PROHIBITED", summary: "No illegal drugs, cannabis, CBD, THC or kratom, and nothing made for using them." },
  { id: "alcohol-tobacco", title: "Alcohol, tobacco and vapes", severity: "BOTH", summary: "No tobacco, nicotine or vapes. Alcohol needs a license and our OK." },
  { id: "medicine", title: "Medicine, medical devices and health claims", severity: "BOTH", summary: "No prescription drugs, and no claims that a product cures or treats a disease. Medical devices need our OK." },
  { id: "counterfeit", title: "Fakes, stolen goods and other people's work", severity: "PROHIBITED", summary: "No counterfeits, replicas of brands, stolen goods or pirated software and media." },
  { id: "hazardous", title: "Hazardous materials, chemicals and batteries", severity: "BOTH", summary: "No asbestos, lead paint or poisons. Pesticides, fuels and loose lithium batteries need our OK." },
  { id: "recalls-children", title: "Recalled products and children's items", severity: "BOTH", summary: "Nothing that has been recalled, and no used car seats or used cribs. New items for children have to meet federal safety rules." },
  { id: "food", title: "Food and drink", severity: "BOTH", summary: "Homemade food is fine only where your state allows it, with the label and allergens it asks for. No raw milk or home-canned meat." },
  { id: "animals", title: "Animals and animal parts", severity: "BOTH", summary: "No live animals, and no ivory or parts from protected species. Taxidermy, fur and exotic leather need our OK." },
  { id: "human", title: "Human remains and body fluids", severity: "PROHIBITED", summary: "No human bones, organs, blood or breast milk." },
  { id: "adult", title: "Adult content and services", severity: "BOTH", summary: "No pornography, sex toys or sexual services. Boudoir photography needs our OK." },
  { id: "minors", title: "Anything that harms children", severity: "PROHIBITED", summary: "Nothing that sexualizes or exploits a child. We report it." },
  { id: "gambling", title: "Gambling and lotteries", severity: "PROHIBITED", summary: "No bets, lottery tickets, raffles or paid prize draws." },
  { id: "financial", title: "Money, investments and gift cards", severity: "PROHIBITED", summary: "No loans, investments, crypto, gift cards, money transfers or get-rich plans." },
  { id: "hate", title: "Hate and harassment", severity: "PROHIBITED", summary: "Nothing that promotes hate, and nothing that turns buyers away because of who they are." },
  { id: "privacy", title: "Personal data, hacking and spying", severity: "BOTH", summary: "No hacked accounts, personal data, spyware or signal jammers. Lock picks and cameras made to be hidden need our OK." },
  { id: "documents", title: "Fake documents and official items", severity: "PROHIBITED", summary: "No fake IDs, diplomas, certificates or money, and no real or copied badges." },
  { id: "licensed-services", title: "Services that need a license", severity: "RESTRICTED", summary: "Electrical, plumbing, gas, roofing, childcare, health, legal and similar work needs the license your state asks for." },
  { id: "unsafe-services", title: "Unsafe or illegal services", severity: "PROHIBITED", summary: "No work without a required license or permit, no tampering with safety or emissions equipment, and no doing someone's schoolwork." },
  { id: "payments", title: "Paying outside Fixer Market and selling leads", severity: "PROHIBITED", summary: "Don't ask buyers to pay you another way. No selling leads, followers or reviews." },
  { id: "digital", title: "Digital goods", severity: "RESTRICTED", summary: "Only sell files you made or have the right to sell. Buyers can't check out with digital items yet." },
  { id: "used", title: "Used goods", severity: "BOTH", summary: "Say that it's used and show its real condition. No used underwear, makeup or helmets, and used mattresses need our OK." },
  { id: "tickets-property-vehicles", title: "Tickets, real estate and vehicles", severity: "BOTH", summary: "No homes, land or timeshares, and no used airbags. Event tickets, whole vehicles and some parts need our OK." },
  { id: "politics-tragedy", title: "Elections, tragedies and protected artifacts", severity: "BOTH", summary: "No ballots, no profiting from a tragedy, and nothing taken from graves or protected land. Political fundraising needs our OK." },
  { id: "other", title: "Anything else that puts people in danger", severity: "PROHIBITED", summary: "We can turn down an item that isn't listed here if it could seriously hurt someone or breaks the law. We'll tell you why." },
] as const satisfies readonly PolicyCategory[];

export type PolicyCategoryId = (typeof POLICY_CATEGORIES)[number]["id"];
