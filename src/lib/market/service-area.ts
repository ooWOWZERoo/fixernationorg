// Does a service listing cover an address? Pure: reads the Territory fields it is given, no geocoding.
import { resolveCounty } from "../us-geo";
import { normalizeStateAbbr } from "../us-states";

export interface ServiceTerritory {
  scope: string;
  status: string;
  state: string | null;
  county: string | null;
  city: string | null;
  zip: string | null;
}

export interface ServiceAddress {
  state: string;
  city: string;
  zip: string;
  /** Needed to match county territories. It is never worked out from the city or ZIP code. */
  county?: string | null;
}

const zip5 = (v: string | null | undefined) => /^(\d{5})(?:-?\d{4})?$/.exec((v ?? "").trim())?.[1] ?? null;
const words = (v: string | null | undefined) => (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");

function covers(t: ServiceTerritory, a: ServiceAddress): boolean {
  if (t.scope === "ZIP") {
    const zip = zip5(t.zip);
    return zip !== null && zip === zip5(a.zip);
  }
  const state = normalizeStateAbbr(t.state);
  if (state === null || state !== normalizeStateAbbr(a.state)) return false;
  if (t.scope === "CITY") return words(t.city) !== "" && words(t.city) === words(a.city);
  if (t.scope === "COUNTY") {
    const county = resolveCounty(state, t.county ?? "");
    return county !== null && county === resolveCounty(state, a.county ?? "");
  }
  return t.scope === "STATE";
}

const MATCHED_SCOPES = ["ZIP", "CITY", "COUNTY", "STATE"];

/**
 * True when any of the listing's territories covers the address: ZIP code, then
 * city and state, then county and state, then the whole state. Each territory is
 * read by its own scope, so a ZIP territory that also names a city covers only
 * the ZIP code. Inactive territories and other scopes never match.
 */
export function serviceAreaMatches(listing: { territories: { territory: ServiceTerritory }[] }, address: ServiceAddress): boolean {
  const active = listing.territories.map((t) => t.territory).filter((t) => t.status !== "INACTIVE");
  return MATCHED_SCOPES.some((scope) => active.some((t) => t.scope === scope && covers(t, address)));
}
