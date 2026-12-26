<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules
- Account entry points use nullable owner-scoped company/profile reads and career-aware destinations; admin access is company-independent — supports pilot-only accounts.
- Flight Logbook reads all completed owner flights with paginated RLS-scoped queries, includes retired aircraft, and uses settled net/minutes rather than current quotes or accelerated elapsed time — preserves historical results without schema changes.
- Money-changing actions run only in SECURITY DEFINER SQL functions (create_company, lease_aircraft, settle_flight); clients have SELECT-only access — keeps the ledger tamper-proof.
- company_ledger is append-only (trigger blocks UPDATE/DELETE); balance = latest balance_after — full audit trail.
- Transaction history resolves flight references with owner-scoped SECURITY INVOKER joins, filters before its row limit, and includes returned aircraft; settlement descriptions freeze flight number, registration and route without rewriting past ledger entries.
- Flight numbers are allocated under a company-row lock from ICAO + a sequence starting at 101, unique per company, with an authenticated dispatch-time override; UUIDs remain internal references so readable identities do not affect ledger integrity.
- Economy settings and aircraft specifications are read from database tables; flight quotes are calculated in SQL and frozen at dispatch — UI and settlement must share the same rules.
- Charter uses seven tier rates (shared T5–7); short hops ramp linearly to full rate at an admin-set threshold, frozen in SQL — no exploitable cliffs.
- Protected operations use authenticated server functions and owner-scoped RLS; no privileged client queries — company data stays private.
- Web simulation and future ACARS share flight records and settlement; ACARS writes require a separately verified ingestion adapter — manual data cannot impersonate simulator evidence.
- Radar dynamically imports Leaflet and uses Turf nautical-mile/geodesic calculations — avoids SSR browser imports and hand-rolled map geometry.
- Radar airport popups live on the map, not replaceable marker layers; memoize airport filters so clock ticks do not rebuild markers — keeps airport details open during refresh and panning.
- Airport imports retain source provenance, provisional size classification and nullable fuel/runway data — missing information must not be fabricated.
- Administrator authorization lives in protected user_roles and is checked by authenticated server functions and RLS; profile metadata never grants privileges.
- Simulated airport fuel is separate from nullable real-world availability; dispatch reserves stock transactionally and cancellation returns it exactly once.
- Radar metrics expose only aggregate airport activity and stock, never other companies' flight details; pagination covers the entire network.
- Compute radar-wide supplies with set-based joins and one economy-settings read, not per-airport helper calls; this avoids statement timeouts across the full network.
- Lease contracts store term/rate snapshots; authenticated SQL synchronizes due weekly ledger payments before operations, caps billing at expiry and excludes returned aircraft from active fleet limits.
- Aircraft P&L aggregates the complete owner ledger by registration/flight reference and accrues lease cost across contract periods; refundable deposits are assets, not expenses.
- Fuel mass uses editable fuel-specific densities and exact US-gallon/litre and pound/kg conversion constants; planned reserve is separate from billed consumption and never constitutes ACARS validation.
- Country registration rules live in a read-only catalogue; acquisition serializes allocation and enforces a global normalized unique index, preserving old registrations for ledger references.
- Owned aircraft use a transactional purchase ledger entry and price snapshot, bypass lease expiry checks, and do not count toward lease limits; acquisition is an asset, not an operating expense.
- Daily results aggregate the complete owner ledger and prorated contract accrual in SQL; web-test arrivals settle idempotently on authenticated operational refresh, never as ACARS evidence.
- FOB investments and obligations serialize on the owner company row; SQL freezes airport-specific discounts into quotes and settlement consumes those quotes — prevents double billing and quote drift.
- Financial debt is the negative ledger cash balance after obligations; recovery closes infrastructure and liquidates aircraft via new ledger entries without deleting history — preserves auditability.
- Airport supply reset is admin-only and refuses active flights under a dispatch-blocking table lock — preserves transactional fuel reservations.
- Leaderboard reads use an authenticated aggregate-only SQL function served from a lazily refreshed 15-minute snapshot (docs/sql/0135: leaderboard_totals_snapshot / pilot_leaderboard_snapshot, try-lock refresh, no cron); net worth values active aircraft/deposits and FOB ledger investment, excluding retired assets, and UTC weekly snapshots are captured lazily to avoid external scheduling dependencies. Supporter badges are cosmetic and changed only by admin-checked SQL functions.
- ACARS routes call key-checking SQL; positions overwrite flight telemetry; PIREPs reuse settle_flight; SimBrief only prefills dispatch — one settlement path.
- Pilot careers live on profiles (role, callsign, type ratings, single roster contract) with a separate append-only pilot_ledger; Pilot Only careers never receive a starting grant and change only through SECURITY DEFINER functions — prevents multi-account cash farming.
- ACARS position rate limits, plausibility checks and duplicate-PIREP rejection run inside the key-checking SQL functions, so every gateway path enforces them.
- Pilot flights use pilot_flight_action acting as aircraft owner; flights triggers attach pilot context, enforce reservations and split commission/payout to pilot_ledger — one settlement path.
- Personal aircraft sit in a hidden is_personal company of the pilot (filter is_personal=false in company reads); stakes ≤30% priced from net worth, 7-day lock, weekly dividends from operating profit.
- Cargo/missions pass options to flight_quote_cargo via a transaction-local setting; mission board refreshes lazily, late cuts apply in settle_flight — one settlement path.
- Homepage reads only anon aggregate counts — no player data.
- Used market: flights-completion trigger accrues airframe hours; SQL depreciated_value prices net worth, broker and P2P listings — one valuation rule.
- CR-18 freight uses deterministic ICAO-phased supply/demand snapshots inside the shared cargo quote; specialist stock (actual pool × Supply) loads before Air Mail, Specialist freight and match/boom bonuses exist only for destination-imported categories (no match = Air Mail only), Demand scales them independently of destination stock, and dispatch freezes the split/price — no cron, pool overfill or arrival rerating.

- Dispatch metric preference is browser-local; SC/BH uses quote air minutes (discovery uses distance/cruise) plus an 18-minute display-only allowance, never settlement hours — avoids extra quote calls or economy drift.
- CR21 recovery and CR25 cadence patch installed key-checking SQL functions in a replayable manual migration, preserving existing pilot/mission guards; HTTP recovery errors expose code and whitelisted fuel targets — matches the desktop client without replacing production logic.
- Lease term discounts (1w 0%/2w 5%/3w 7%/4w+ 9%) apply only to aircraft_types.weekly_rate via shared src/lib/lease-terms.ts mirrored by SQL lease_term_discount; buyout = depreciated_value minus loyalty minus full deposit, posted as AIRCRAFT_PURCHASE — never derive lease rates from purchase_price.
- Dispatch 2.0 Route Board: get_route_board picks ≤30 destinations per aircraft per UTC hour via md5 seed (≤3 own FBOs first, demand-weighted draw), hard runway physics (paved/unpaved × 1.1, overrides win) and quotes each route with its own auto-load; hourly client cache has no polling; Ad-hoc submits one ICAO or cached HQ/FBO, with no discovery/alternatives — avoids batch quotes.
- CR-30 gates reads, quotes/reservations/dispatch per company; lazy SQL expiry, no cron.
- Owner reads of flights / company_ledger / fleet_aircraft always add an explicit company_id filter (RLS is a row filter, not an index condition); indexes on flights or company_ledger are built in a separate CONCURRENTLY file run statement by statement (docs/sql/0135b).
- Flight numbers are not identifiers: they repeat across a company's history and are unique only among its active flights (flights_company_number_active_unique, docs/sql/0136b). Always identify flights by flights.id, never by flight_number.
- Maintenance check pricing has one formula: mx_quote_at (docs/sql/0137), used by maintenance_quote / perform_maintenance and maintenance_plan. Never re-implement check prices in the frontend; the Dashboard MRO tag only decides *which* aircraft are due from cached fleet + economy and prices on click.
- Overdue MRO (docs/sql/0138, CR-54): zones OK/OVERDUE/GROUNDED are computed in SQL (`mx_overdue_state`) and mirrored read-only in `src/lib/maintenance.ts`; guest checks go through `perform_maintenance_guest` only, cross-company ledger posts need `act_as` (never `company_post` for another company without it). Re-run 0138 after replaying 0127/0137.
- Airline reputation (docs/sql/0139, CR-55): ratings change only in the deferred `flights_reputation` trigger (`reputation_apply`, one event per flight, never recalculated); quotes read `reputation_terms` and freeze `estimate.reputation`, settlement never re-reads the rating. Frontend only formats (`src/lib/reputation.ts`); the Dossier gets bands from `reputation_public`, never component numbers. Re-run 0139 after replaying 0084/0118/0128/0133/0138.
- Demand wave and crisis impact (docs/sql/0141, CR-56): demand is lowered only through `supply_terms` inside the quote (`dfac × pax_mult`, `saturation.cargo.factor × cargo_mult`), frozen as `estimate.supply`; never scale airport pool capacities for regulation; `development_level` is written only by CR-65 (`airport_dev_set_level`, docs/sql/0155) and never feeds demand or pools. Airlift zone flights, missions and relay legs must stay penalty-free. `src/lib/supply.ts` mirrors `supply_wave_at`; keep both in sync. Re-run 0141 after replaying 0084 or 0139.
- PIREP review (docs/sql/0146, CR-60): low fuel burn settles with a soft `review_flags` entry; only `acars_pirep` decides soft vs hard and its reply states `status`/`cancellation_reason`/`review_flags`. Admin corrections go through `admin_pirep_review_action` only (new ledger entries, never edits of settled flights or frozen quotes); the queue is `pirep_reviews`, read on demand from the Admin PIREPs tab (no polling). Re-run 0146 after replaying 0072 or 0092.
- Airport development (docs/sql/0155, CR-65): bar credit is written only by the deferred `flights_airport_dev` trigger (`airport_dev_ingest`, one fact per flight × airport, voided on CLAWBACK, never recalculated); levels change only in `airport_dev_tick` / `airport_dev_set_level`, which also sets `airports.development_level` (fuel farm only). The level never changes demand, pools or quotes. Airport Special Ops are CR-32 relay contracts tagged `special_ops_id` — never add a second settlement path. Map data comes from `radar_map_cell` and `special_ops_map()` (no polling). Re-run 0155 after replaying 0117, 0128, 0142 or the pool functions.
- Registration changes (docs/sql/0156, CR-66): only `lease_buyout_registered` may change `fleet_aircraft.registration` (trigger `cr66_registration_guard`); the old value goes to append-only `fleet_registration_history` and stays reserved forever. Ledger readers that match `company_ledger.reference` to a registration must also match the airframe's former registrations (`aircraft_finance`, `transaction_history_page`, Finances report). Never rewrite past ledger references or descriptions. Re-run 0156 after replaying 0013/0033, 0113 or 0135.
- Airport T (docs/sql/0160/0165, CR-69): `airports.size` is the only input of pax / belly / freighter pools (read live, never copied); change it only through `admin_airport_size_set` (admin Airport T-tool) or a reviewed data file that also sets `size_locked` and logs to `airport_size_log`, and recompute the CR-65 bar target. `scripts/import-airports.py` must keep `WHERE NOT airports.size_locked`; never use `classification_source` for locks (radar filters on `military`). `traffic_note` is display-only (Airport details), never part of the radar projection.
- Dashboard Home base (docs/sql/0167, CR-74): the card reads `my_bases_development(company)` — ONE read for the home base + open FBOs (<= 3 airports); never loop `airport_development_card` per airport. "Today" uses the same predicate as `airport_development_card` (owner cap, current level, UTC day). Long `staleTime`, refresh only via `dashboardRefreshKeys` or the card's Refresh button (30 s cooldown); never a timer or `refetchInterval`.
- Dashboard KPI row (CR-75): the Airline card and the roll-up half of the Results card are derived in the browser from `companyResultsQuery`, `bases.health` and `companyReputationQuery` (no new request, no SQL); `dashboard-rollup.ts` is the only place for week / cumulative / drawdown maths. "Net" is the operating result, never capital; "Obligations covered" covers leases and FBOs only.
- Account deletion and legal consents (docs/sql/0182, CR-86): delete accounts only through `account_deletion_execute` (anonymisation: never DELETE flights, ledgers, leases or stakes) followed by an Auth SOFT delete (`deleteUser(id, true)`); a hard delete of auth.users cascades into the append-only pilot_ledger. Legal texts live in `src/components/legal/content.tsx`; a new version = INSERT into `legal_versions` + bump `LEGAL_VERSIONS` in `src/lib/legal.ts` in the same deploy. `legal_status` is read once (staleTime 1 h), never polled.
- Freelancer career (docs/sql/0192, CR-97): one account can own two `companies` rows, a business (`is_personal = false`) and a private hangar (`is_personal = true`). Never read "the" company with `WHERE user_id = auth.uid()` alone: use `my_company_id()`, or the company of the aircraft / flight. `business_type` changes only in `convert_to_airline`; new airline-only features need the `freelancer_module_guard` trigger and a `business_type = 'AIRLINE'` filter on boards. Conversion and progress amounts come from `freelancer_status()`, never from the browser.
- Company balance (docs/sql/0193, CR-98): `company_balance()` is for the owner's own reads and returns 0 for other callers. SQL that moves money reads `company_cash(company)` instead (server-only).
- Patching a live function (`pg_get_functiondef` + anchor replace): about 100 PROD functions have CRLF line ends, so normalise with `replace(def, chr(13)||chr(10), chr(10))` before matching a multi-line anchor (docs/sql/0192).
- Private account of an airline owner (docs/sql/0194, CR-99): the pilot wallet of an account with an AIRLINE may pay only for private flights and a private aircraft. Any new RPC that spends the wallet must refuse `owner_private_on() AND owns_airline(uid)`; money never goes from the wallet to the company. Everything that resets an airline calls `private_forfeit`.
- Special Ops board (docs/sql/0205, CR-107): `get_special_ops_board()` returns shipments in the `get_relay_board` row shape and visibility rule, so /missions renders them with the relay components; a new relay board column must be added to both functions.
- Fuel choice outside /dispatch (docs/sql/0207, CR-110): missions, relay and warehouse use `MissionFuelPanel` + `mission-fuel.ts`; prices and limits come from the quote, the server decides at dispatch. Every SQL path that calls `flight_quote_cargo` / `dispatch_flight` directly must call `set_target_fuel(aircraft, target)` first, otherwise fuel already in the tanks is missing from the MTOW check. Re-run 0207 after replaying 0117 or 0203.

