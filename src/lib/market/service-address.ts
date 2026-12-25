// Checks where a service will happen. The booking form uses asksForCounty() and checkout runs
// validateServiceAddress() on the server (SP-M4b). Pure: no database and no geocoding.
import { z } from "zod";
import { resolveCounty } from "../us-geo";
import { normalizeStateAbbr } from "../us-states";
import { serviceAreaMatches, type ServiceTerritory } from "./service-area";

export interface ServiceArea {
  territories: { territory: ServiceTerritory }[];
}

const line = (message: string) => z.string().trim().min(1, message).max(200);
const optional = z.string().trim().max(200).nullish().transform((v) => v || null);

export const serviceAddressSchema = z
  .object({
    line1: line("Enter the street address."),
    line2: optional,
    city: line("Enter the city."),
    state: z.string().trim().min(1, "Pick a state.").max(40),
    zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, "Enter a 5-digit US ZIP code."),
    county: optional,
  })
  .strict();

export interface CheckedServiceAddress {
  line1: string;
  line2: string | null;
  city: string;
  /** Two letters. */
  state: string;
  zip: string;
  /** The full county name. Null when the buyer wasn't asked for one, or gave one we couldn't match. */
  county: string | null;
}

export type AddressCheck =
  | { ok: true; address: CheckedServiceAddress }
  | { ok: false; code: "invalid" | "county_needed" | "county_unknown" | "outside_area"; field: string | null; message: string };

const countyAreas = (listing: ServiceArea) => listing.territories.map((t) => t.territory).filter((t) => t.scope === "COUNTY" && t.status !== "INACTIVE");

/** True when the form has to ask for the county. It's never worked out from the city or ZIP code. */
export const asksForCounty = (listing: ServiceArea): boolean => countyAreas(listing).length > 0;

export function validateServiceAddress(listing: ServiceArea, input: unknown): AddressCheck {
  const no = (code: Exclude<AddressCheck, { ok: true }>["code"], field: string | null, message: string): AddressCheck => ({ ok: false, code, field, message });
  const parsed = serviceAddressSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return no("invalid", issue.path.length > 0 ? String(issue.path[0]) : null, issue.message);
  }
  const state = normalizeStateAbbr(parsed.data.state);
  if (state === null) return no("invalid", "state", "Pick a state.");
  const county = parsed.data.county === null ? null : resolveCounty(state, parsed.data.county);
  const address: CheckedServiceAddress = { ...parsed.data, state, county };
  if (serviceAreaMatches(listing, address)) return { ok: true, address };
  // Only ask again when the county could change the answer.
  if (county === null && countyAreas(listing).some((t) => normalizeStateAbbr(t.state) === state)) {
    return parsed.data.county === null
      ? no("county_needed", "county", "Enter your county. This seller works in certain counties only.")
      : no("county_unknown", "county", "We don't know that county in " + state + ". Check the spelling.");
  }
  return no("outside_area", null, "This seller doesn't work at that address.");
}
