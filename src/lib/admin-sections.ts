import { isAirportDevKey, isMaintenanceKey, isReputationKey, isSupplyKey } from "./admin-rules";

/**
 * CR-88: how the Admin panel is organised. 8 groups, each with sub-sections (the old flat tabs became sections).
 * `keySection(key)` decides where an economy_config key is rendered: legacy predicates first (they own the keys that
 * have dedicated labels/ranges), then prefix rules (first match wins), otherwise "unassigned" (shown with a warning).
 * Presentation only: nothing here touches validation, RPCs, the ledger, frozen quotes or settled flights.
 */
export type AdminSection = { id: string; label: string; blurb?: string; generic?: true };
export type AdminGroup = { id: string; label: string; sections: AdminSection[] };

export const ADMIN_GROUPS: AdminGroup[] = [
  { id: "economy-markets", label: "Economy & markets", sections: [
    { id: "economy", label: "Core economy" },
    { id: "earnings", label: "Player earnings" },
    { id: "cargo", label: "Cargo & freighters", generic: true, blurb: "Transit stock left at the destination, freighter pools, refill and short-hop rules." },
    { id: "warehouse", label: "Commodity warehouse", generic: true, blurb: "Factory deals during a production boom (CR-101): switch, level, capacity, order limits and fee, locked bonus, shelf life per category. The module's price and upkeep (fob_warehouse_*) are in FBO & HQ." },
    { id: "supply", label: "Demand wave" },
  ] },
  { id: "fleet-maintenance", label: "Fleet & maintenance", sections: [
    { id: "fleet", label: "Aircraft catalogue" },
    { id: "leasing", label: "Leasing, ownership & spot rental", generic: true, blurb: "Lease terms, owned-aircraft buyback and retrofit, used market, Spot Rental." },
    { id: "maintenance", label: "Maintenance & MRO" },
    { id: "mro", label: "MRO rules & unpaved", generic: true, blurb: "Overdue checks and grounding, guest Maintenance Bay, broker deductions, gravel kit and Bush league." },
  ] },
  { id: "missions-events", label: "Missions & events", sections: [
    { id: "missions", label: "Missions & board", generic: true, blurb: "Special missions (AOG, MEDEVAC), charters, mission pills, board size and Local Ops." },
    { id: "crisis", label: "World crisis missions", generic: true, blurb: "Real-world crisis feed (CR-47): thresholds, relay hubs and rewards. Demand impact lives in Demand wave." },
    { id: "airlift", label: "Airlift", generic: true, blurb: "Community Airlift events (CR-49): goals, windows, bonus pool and supply web." },
    { id: "coop", label: "Co-op relay", generic: true, blurb: "Relay freight contracts (CR-32): distances, legs, escrow and reservations." },
  ] },
  { id: "airports-fbo", label: "Airports & FBO", sections: [
    { id: "airport-dev", label: "Airport development" },
    { id: "airport-size", label: "Airport T-tool" },
    { id: "airport-pools", label: "Airport pools & demand", generic: true, blurb: "Passenger capacity, regeneration and demand multipliers by airport size." },
    { id: "fbo", label: "FBO & HQ", generic: true, blurb: "FBO setup and upkeep, commercial services, decommissioning and HQ relocation." },
  ] },
  { id: "flight-ops", label: "Flight ops & ACARS", sections: [
    { id: "acars", label: "ACARS, PIREP & limits", generic: true, blurb: "Pause and TOD hold, stale-flight sweep, dispatch caps, PIREP soft flags, active flights per pilot." },
    { id: "weather", label: "Real weather ops", generic: true, blurb: "METAR matching, crosswind and gust conditions, weather bonus caps (CR-85)." },
    { id: "pireps", label: "PIREP review" },
  ] },
  { id: "reputation-competition", label: "Reputation & competition", sections: [
    { id: "reputation", label: "Airline reputation" },
    { id: "seasons", label: "League seasons" },
    { id: "league-rules", label: "Season rules", generic: true, blurb: "Season length, trophies and Beta Pilot badge thresholds." },
    { id: "scheduled-routes", label: "Scheduled routes", generic: true, blurb: "Weekly PAX pledges on a route (CR-100): switch, slots per FBO, bonus, reputation stake and caps." },
    { id: "connections", label: "Connecting passengers", generic: true, blurb: "Passengers who fly on from a hub (CR-128): main switch, alliance and other-airline destinations, waiting time, split and reputation." },
    { id: "alliances", label: "Alliances" },
    { id: "alliance-rules", label: "Alliance rules", generic: true, blurb: "Alliance size, invitations, cooldowns, crew flights and Cup scoring (CR-81)." },
    { id: "share", label: "Flight share card", generic: true, blurb: "Public flight card limits (CR-87)." },
  ] },
  { id: "players", label: "Players & moderation", sections: [
    { id: "users", label: "Users & companies" },
    { id: "funnel", label: "Activation funnel" },
    { id: "player-rules", label: "Anti-abuse & limits", generic: true, blurb: "SC-flow guard between players and company vacation pool." },
    { id: "beta", label: "Player access" },
    { id: "freelancer", label: "Freelancer & private aircraft", generic: true, blurb: "Opens the freelancer start and sets its capital, limits, conversion goal, freeze and fresh start (CR-97). Private aircraft for airline owners (CR-99). Closing an airline and going back to freelancing (CR-115)." },
    { id: "deletions", label: "Account deletions" },
  ] },
  { id: "site-system", label: "Site & system", sections: [
    { id: "maintenance-mode", label: "Maintenance mode" },
    { id: "donations", label: "Donations" },
    { id: "snapshots", label: "Snapshot timers", generic: true, blurb: "How often leaderboards and the radar snapshot are rebuilt." },
    { id: "websim", label: "Web simulation", generic: true, blurb: "Web (non-ACARS) simulation switch and time scale." },
    { id: "unassigned", label: "Unassigned", generic: true, blurb: "Settings that match no section yet. Add a rule in src/lib/admin-sections.ts." },
  ] },
];

export const DEFAULT_SECTION = "economy";
const SECTION_IDS = new Set(ADMIN_GROUPS.flatMap(g => g.sections.map(s => s.id)));
export const isSectionId = (id: string | undefined): id is string => !!id && SECTION_IDS.has(id);
export const groupOfSection = (id: string) => ADMIN_GROUPS.find(g => g.sections.some(s => s.id === id)) ?? ADMIN_GROUPS[0]!;
export const findSection = (id: string) => ADMIN_GROUPS.flatMap(g => g.sections).find(s => s.id === id);

// Order matters: first match wins.
const RULES: Array<[section: string, pattern: RegExp]> = [
  ["scheduled-routes", /^route_pledges?_/],
  ["connections", /^connections_/],
  ["warehouse", /^warehouse_/],
  ["supply", /^(supply_|crisis_impact_)/],
  ["reputation", /^reputation_/],
  ["airport-dev", /^(airport_dev_|hub_dev_|hub_conn_|special_ops_)/],
  ["freelancer", /^(freelancer_|owner_private_|airline_exit_)/],
  ["player-rules", /^(sc_flow_|vacation_days_per_year$)/],
  ["snapshots", /^(leaderboard|radar)_snapshot_/],
  ["websim", /^(web_simulation_enabled|simulation_time_scale)$/],
  ["share", /^flight_share_/],
  ["alliance-rules", /^alliances?_/],
  ["league-rules", /^(league_season_|beta_pilot_)/],
  ["weather", /^weather_/],
  ["acars", /^(acars_|stale_flight_|dispatch_preflight_|pirep_|pilot_max_)/],
  ["coop", /^coop_/],
  ["airlift", /^airlift_/],
  ["crisis", /^crisis_/],
  ["missions", /^(special_mission_|charter_(?!by_tier)|mission_|local_ops_)/],
  ["fbo", /^(fbo_|fob_|hq_relocation_)/],
  ["airport-pools", /^(airport_capacities$|burnout_idle_hours$|hourly_rate$|initial_stock$|natural_cap$|transit_cap$|route_board_|demand_factor_by_size$|hub_fare_bonus_by_size$)/],
  ["cargo", /^(cargo_|freighter_)/],
  ["mro", /^(maintenance_|mx_|broker_|gravel_|unpaved_|bush_league_)/],
  ["leasing", /^(lease_|owned_|used_market_|spot_rental_|secondary_hub_|max_active_leases$|aircraft_reservation_minutes$)/],
  ["economy", /^(fare_|short_hop_|charter_by_tier$|dissolve_|fuel_|landing_|airport_fee_|handling_rate$|remote_airport_|initial_fuel_|starting_capital$|insolvency_|liquidity_|stake_|type_rating_|recruitment_|route_saturation_|freight_|dispatch_usable_|passenger_weight_)/],
];

export function keySection(key: string): string {
  if (isMaintenanceKey(key)) return "maintenance";
  if (isReputationKey(key)) return "reputation";
  if (isAirportDevKey(key)) return "airport-dev";
  if (isSupplyKey(key)) return "supply";
  for (const [section, pattern] of RULES) if (pattern.test(key)) return section;
  return "unassigned";
}
