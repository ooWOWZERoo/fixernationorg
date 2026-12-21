// The Preview origin is injected by next.config.js only for the isolated deployment.
export function siteOrigin(productionOrigin = process.env.NEXTAUTH_URL ?? "https://fixernation.org"): string {
  if (process.env.NEXT_PUBLIC_FNO_PREVIEW === "1") {
    const origin = process.env.NEXT_PUBLIC_FNO_PREVIEW_ORIGIN;
    if (!origin) throw new Error("[preview] Missing validated Preview origin.");
    return origin;
  }
  return productionOrigin;
}
