// Plain-language insights for the admin Products page. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface ProductInsightInput {
  incomplete: number;
}

export function productInsights(i: ProductInsightInput): InsightData[] {
  const out: InsightData[] = [];
  if (i.incomplete > 0) {
    out.push({
      id: "products-incomplete",
      tone: "watch",
      text: `${plural(i.incomplete, "active product is", "active products are")} missing a price or an image. Open each one and finish the setup so it can be sold.`,
      href: "/admin/products?setup=incomplete",
      linkLabel: "Review products",
    });
  }
  return out;
}
