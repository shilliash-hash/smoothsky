/** CR-83 / CR-95: business-aviation hubs, the admin-editable ICAO list in economy_config.mission_bizjet_hubs. */
export const BIZ_HUBS_KEY = "mission_bizjet_hubs";
export const BIZ_HUB_HINT = "Business-aviation hub: Bizjet - T4 missions often fly here. No effect on ticket prices.";

/** Set of hub ICAO codes from the already cached economy config; anything that is not a list of codes is an empty set. */
export function bizHubSet(economy: Record<string, unknown> | null | undefined): ReadonlySet<string> {
  const list = economy?.[BIZ_HUBS_KEY];
  return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
}

/** Free text → ICAO codes: split on spaces, commas or new lines, upper-cased, without duplicates. */
export function parseIcaoList(text: string): string[] {
  return [...new Set(text.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
}
