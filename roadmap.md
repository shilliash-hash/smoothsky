# Roadmap

## Radar — tactical airport and flight detail panels
- [x] Rebuild selected-airport telemetry, freight profile, fuel, range and FBO synergy using only existing radar data and local memoized calculations.
- [x] Rebuild selected-flight timeline and telemetry from the existing live-radar feed; preserve operations actions and close controls.
- [x] Cache cargo pools for 10 minutes (30-minute garbage collection, no focus/reconnect refetch) and static tier airports for seven days without focus refetch.
- [x] Run focused calculation/cache tests and inspect preview compilation; 22 tests passed and build OK. No browser checks, SQL or deployment changes; visual confirmation remains manual.

## Dispatch — Active pilot flight gate
- [x] Redirect to Dashboard after successful dispatch without refreshing the planner first.
- [x] Check the current pilot's active flight by operator_id before operations/fleet loading; show only that flight with no automatic planning or telemetry polling, and recheck once on every entry.
- [x] Preserve briefing, recall, test actions and on-demand divert resolution without cyclic continuation quotes; 62 focused tests passed and preview compilation OK. No browser tests, database or deployment changes; visual confirmation remains manual.

## CR-30 — Company-wide vacation dispatch gate
- [x] Check vacation before any Dispatch operations/fleet reads; unmount planning while paused and retain End Vacation Early.
- [x] Reject owner quote/dispatch server actions before obligation/quote work; share the vacation cache and refresh once at expiry without polling.
- [x] Prepare replayable manual SQL 0105: block company-wide board/quotes/pilot reservations and remove paused aircraft from the pilot planning fleet.
- [x] 23 local vacation/dispatch/route-board tests passed; preview compilation OK; no browser tests or live data mutations.
- [x] Run docs/sql/0105_cr30_vacation_dispatch_gate.sql manually on PROD after 0104 — It is on PROD (`assert_aircraft_company_open` missing).

## Dispatch 2.0 — UI refinement
- [x] Increase Route Board list max height to 800px / 880px on large screens.
- [x] Replace legacy Ad-hoc discovery with explicit ICAO submission and cached HQ/FBO shortcuts; remove list filters, refresh and alternative-route queries.
- [x] Preview compilation OK; 32 existing route-board/deal/metric tests passed. No SQL, live database changes or automated browser checks; visual verification remains manual.

## Dispatch Quick Guide — Etap 2
- [x] Add an SSR-safe three-step Master–Detail guide with Next/Done, persistent Hide tips and a header help button; browser storage only, no SQL or game-logic changes.
- [x] Manual signed-in visual and interaction check remains with the user; no automated browser checks.

## Egress optimization — 49,000-airport production catalogue
- [x] Add a global two-minute idle guard through TanStack Query focusManager; pause every polling query while idle or hidden and resume on activity.
- [x] Replace full-catalogue Onboarding and Crew reads with debounced, server-side searches capped at 25 airports.
- [x] Narrow Radar airport/pool projections and refresh airport context every 60 seconds instead of 15 seconds.
- [x] Remove heavy flight JSONB from cyclic getOperations; retain active-flight detail and load completed debriefs on demand.
- [x] Prepare replayable manual SQL 0099 for slim Dispatch airport payloads without changing range, quote or settlement rules.
- [x] 54 focused tests and TypeScript verification passed; no automated browser checks or live database deployment.
- [x] docs/sql/0099_slim_dispatch_airports.sql deployed to PROD (verified 2026-12-10).

## CR-18 — Dispatch route signals
- [x] Add a local Industry Match filter based on deterministic origin exports and destination imports, without additional airport catalogue queries or economy changes.
- [x] Replace TOP DEAL labels with compact Diamond (passenger-only leader at least 15% ahead) and Package (industry match) signals on destination cards, the selected estimate and mini-map; explain that passenger tickets remain core Commercial income.
- [x] 24 focused deal/industry tests passed, including exact 15% boundaries; latest preview TypeScript/build check OK, no live database changes or automated browser checks.
- [ ] Manual signed-in Dispatch visual and interaction check remains with the user.

## CR-18 — Market display correction
- [x] Remove market-cycle countdowns and misleading destination-full text; preserve boom status and administrator-tuned bonuses.
- [x] Prepare manual SQL 0096 separating specialist demand from destination fullness; 15 isolated SQL/freight tests passed, including quote freezing and replay; preview compilation OK, no browser checks or live database changes.
- [x] SQL 0096 deployed to PROD (verified 2026-12-10).

## CR-18 — Dynamic freight supply & demand
- [x] Add replayable manual SQL 0095: staggered 12h supply/demand cycles, capped specialist pool, dynamic match/boom bonus, greedy Air Mail top-up and dispatch freezing.
- [x] Add compact Dispatch supply/demand bars and specialist/Air Mail load breakdown; keep legacy quote fallback before SQL deployment.
- [x] Add Admin Economy controls and focused isolated SQL/TypeScript tests; 134 tests and TypeScript/build checks passed, no browser checks or live player database changes.
- [x] docs/sql/0095_cr18_dynamic_freight_market.sql deployed to PROD (verified 2026-12-10).

## Per-tier short-hop thresholds
- [x] Add replayable manual SQL 0094 with T1–T7 defaults 90/150/240/320/350/450/600 NM and legacy global fallback.
- [x] Add independent Admin Economy controls, validation and missing-setting upsert without changing frozen historical quotes.
- [x] 52 focused PGlite/admin tests and TypeScript check passed; no browser or live player database changes. docs/sql/0094 deployed to PROD (verified 2026-12-10).

## CR-21 / CR-25 / Dispatch BH
- [x] Prepare manual SQL (docs/sql/0092): bounded reconnect fuel recovery and adaptive GPS windows.
- [x] Reduce live radar polling to 15 seconds; add browser-local Total Net / SC per Block Hour preference in Dispatch.
- [x] Run focused isolated tests and check preview compilation; live ACARS validation follows manual SQL deployment.

## CR-16 — Financial Reports Dashboard
- [x] Isolated /finances page, authenticated paginated read-only data, UTC 7D/30D/All Time, KPI and cash/balance charts, revenue/cost mixes, Tier and fleet P&L including grouped rentals, route and FBO summaries.
- [x] 36 focused financial/debrief calculation tests passed and current preview compilation OK; no browser tests or live player writes. Signed-in visual/readback verification remains manual.

## Special Missions preview
- [x] Inline Preview: Great Circle mission route and nearest fitting airline aircraft with registration, parked airport and ferry NM; no economy/schema changes.
- [x] Twenty targeted selection/mission tests passed; preview compilation OK. No automated browser checks or live player writes; visual interaction remains for manual verification.

## Smooth fuel market + Spot Rental deposit / secondary warmup
- [x] Manual SQL 0086/0087 in docs/sql: continuous 5–7 day fuel cycle capped near 4% relative daily movement, 24/48h forecasts; base-fee-only refundable deposit (default 100%); satellite delivery warmup default 12h. No retrospective deposit charges; frozen flight prices preserved.
- [x] Dispatch forecast icons and five-minute quote refresh; market separates non-refundable base/positioning fees and refundable deposit, checks total affordability and displays satellite warmup; admin settings validated.
- [x] 160 targeted tests passed, including deposit retirement once, continuation retention, restructuring double-refund protection, 12h boundary, prices, deals, divert and Recall; current preview compilation OK. No browser tests, live data writes, ACARS client or deployment-setting changes.
- [x] docs/sql/0087_spot_rental_deposit_warmup.sql deployed to PROD (verified 2026-12-10).
- [x] docs/sql/0086_smooth_fuel_market.sql deployed to PROD (verified 2026-12-10: `airport_fuel_cycle_multiplier` present).

## CR-04 — Etap 4A / 4B
- [x] 4A: przygotować SQL do ręcznego wdrożenia (globalne nasycenie PAX/Cargo, feeder credit, indeksy i sześć ustawień), bez zmian Reacta ani uruchamiania na bazie graczy; zapis w supabase/migrations zablokowany przez platformę, plik w docs/sql.
- [x] 4A: sprawdzić matematykę, zamrożone wyceny, wspólną ścieżkę Best Deals i blokady odprawy w izolowanych testach SQL.
- [x] 4A (docs/sql/0084) wdrożone na PROD (sprawdzone 2026-12-10: idx_flights_route_saturation).
- [x] 4B / Dispatch: kompaktowy badge nasycenia PAX/Cargo i angielski InfoHint z telemetrią okna 36 h, feeder credit oraz progami; kontrola TypeScript OK, bez Vitest i testów przeglądarki.
- [x] 4B / Admin: sześć pól z economy_config w osobnej sekcji, granice zgodne z SQL 4A i walidacja admin-rules.ts; bez Vitest/PGlite dla admina. Pola wymagają istniejących wpisów migracji 4A.

## CR-08 — Fuel Baseline & ACARS Target Fuel Clarity
- [x] Ręczna migracja docs/sql/0085_acars_target_fuel_clarity.sql zwraca pełny target_fuel_gal z fallbackami do weight_budget.planned_fuel_gal i legacy fuel_gal; zachowuje key-check oraz dawny planned_fuel_gal.
- [x] Migracja 0085 wdrożona na PROD (sprawdzone 2026-12-10).
- [x] Debrief: próg Overburn = Trip Burn + Reserve, bez tankeringu; Saved / Within planned reserves / Overburn zależą od zużycia, prawdziwe różnice kosztów pozostają osobno.
- [x] 23 testy CR-08 przechodzą; bieżąca kompilacja OK, bez testów admina i przeglądarki. Rzeczywisty lot ACARS do potwierdzenia po ręcznym wdrożeniu SQL.

## Rzut 1 — CR-02 + CR-03
- [x] CR-02: Cargo w otwartym dymku radaru korzysta z cache TanStack Query, aktualizuje aktualny popup i zachowuje poprzednie dane podczas odświeżeń radaru.
- [x] CR-03: Powrót do karty odświeża sesję przed aktywnymi zapytaniami; błędy sieci są ponawiane bez fałszywego wylogowania, a funkcje serwerowe zachowują błędy RPC zamiast HTML.
- [x] 563 testy i kontrola typów przechodzą; najnowsza kompilacja podglądu OK. Bez automatycznych testów przeglądarki, zmian bazy danych i ustawień wdrożenia; rzeczywiste uśpienie karty pozostaje do potwierdzenia przez użytkownika.

## Rzut 2 — CR-01 Dispatch Timeout / Force Recall
- [x] Automatyczny Recall po 3 h wyłącznie dla nieuruchomionych DISPATCHED bez telemetrii ACARS od 30 min; EN_ROUTE, DIVERTED, departed_at i kontynuacje chronione. Progi edytowalne w /admin, uruchamiane przez istniejące odświeżanie operacji.
- [x] Ręczny Recall z potwierdzeniem w Dispatch i na Dashboardzie; wspólna, idempotentna ścieżka anulowania zwraca paliwo, dopłatę i Spot Rental bez podwójnych zwrotów.
- [x] Migracje 0081–0083 zastosowane; 576 testów i kontrola typów OK, w tym 13 nowych testów CR-01 oraz regresje ACARS, divert i admin cleanup. Bez testów przeglądarkowych i zmian wrangler.jsonc.

## Flight Briefing snapshot
- [x] Read-only modal of the plan approved at dispatch (route, PAX/cargo, W&B vs MTOW, tank/uplift/ramp fuel, estimated economics) in Dispatch rows, dashboard board (Plan), fleet cards (Flight plan) and accepted missions (Mission details); unit toggles shared.
- [x] 7 briefing tests + 33 related tests passed; signed-in desktop/mobile dashboard check with a simulated active flight (no data written), Dispatch/Missions load without errors. A real dispatched flight was not opened.

## Special missions require an aircraft on site
- [x] Accept only with an available airline aircraft parked at the origin that fits the cargo; board shows "reposition to X to accept" or "REG ready at X", Accept disabled otherwise.
- [x] 20 mission tests passed (on-site, elsewhere, busy, too small, personal aircraft); applied definition confirmed; signed-in board checked with 0 of 13 Accept buttons enabled (no aircraft at any origin), no runtime errors. Green "ready" state covered by tests only.

## Divert guidance and dashboard settlement refresh
- [x] Keep diverted flights visible with direct Dispatch actions on the board, fleet and dashboard banner; prioritize diverted aircraft and explain continuation refuelling before taxi, frozen fuel plans and cancellation vs abandonment.
- [x] Shared 15-second board polling refreshes fleet, authoritative balance, filtered history and aircraft details; observed arrivals show ARRIVED confirmation without a reload. 74 regression tests passed, including external-settlement cache/readback and one-time arrival notification. Existing signed-in Dashboard/Dispatch checked; supplemental browser-only rental divert → Continue → arrival verified on desktop/mobile with automatic rental removal and no overflow/runtime errors. No player flight/company created, deleted or modified; real ACARS/simulator flight remains for the user's test. Database, ACARS and deployment variables unchanged; build OK.

## Unified dispatch payload controls
- [x] Add optional selected passengers to shared quote/dispatch/discovery SQL, retaining auto-load defaults, missions, tank accounting and exact pool reservations.
- [x] Move PAX/Cargo controls into Weight & Balance with live MTOW/fuel limits, revenue/margin preview and Auto-load best mix (highest contribution margin across feasible passenger/cargo mixes).
- [x] 192 tests passed; signed-in rental, owned and disposable leased-aircraft quotes checked on desktop/mobile, Commercial/All-Cargo/Ferry and tankering checked with no overflow/runtime errors. Test dispatch recorded exactly 2 PAX + 72 kg cargo, 133 gal fuel and 2414.49/2495 kg MTOW; cancellation refunded uplift, then admin deletion removed only the test account/company/flight. Build OK, deployment vars and ACARS unchanged. Real simulator flight remains unverified.

## Wide-screen Flight Deck layout
- [x] Widen shared workspace/navigation to 1600px, retain responsive side spacing and reposition decorative Aurora logo outside the workspace from 1840px; no game, database, API or deployment changes.
- [x] Signed-in seven-page checks at 2560px and 390px plus Dashboard/Dispatch at 1366px and 5120px passed: shared width capped at 1600px, no horizontal overflow, Aurora stays outside content and is hidden below 1840px; screenshots checked, no runtime errors, build OK.

## Flight debrief cash clarity
- [x] Separate persistent-tank burn value from landing cash; retain rental burn charges, planned comparisons and contribution margin without database/API/deployment changes.
- [x] Fifteen calculation tests passed, including 1323.53 SC landing cash vs 451.47 SC margin, rental billing, missing values and prior divert costs. Signed-in real Logbook debriefs and supplemental persistent-tank browser fixture checked on desktop/mobile without overflow; build OK. This account has only pre-persistent completed flights, so a real persistent-tank debrief remains unavailable; no player records changed.

## ACARS aircraft plausibility
- [x] Add once-per-leg departure minimum (70% frozen safe fuel) after PREFLIGHT and a raw-burn minimum (35% catalogue burn for PIREP hours >=0.6), retaining reconnect evidence, refund-aware cancellation and continuation handling; ACARS, Flight Deck and vars unchanged. Fuel checks are heuristics, not aircraft identification.
- [x] 131 tests passed, including exact 70%/35%/0.6-hour boundaries, reconnect burn, short flights, forged counters, continuation departure/refund and connect → takeoff → tracked landing → settlement readback. Applied key-checked function definitions confirmed; build OK. Real simulator verification is unavailable here; no player flight modified.

## ACARS continuous GPS and real-time guards
- [x] Enforce 20-minute reconnect, per-leg continuous GPS coverage, divert-aware landing validation and aircraft-specific real-time speed limits; preserve refunds, Flight Deck and deployment vars. Speed windows cover frequent packets; already airborne flights skip retrospective coverage only.
- [x] Applied definitions, permissions and schema verified; isolated RPC flow covers connect → takeoff → tracked route → landing → settlement/readback and duplicate rejection, plus reconnect, phase spoofing, dynamic limits, fuel refunds and continuation. Real simulator/desktop ACARS verification remains unavailable in the sandbox.

## Public dossier hub cleanup
- [x] Merge main-hub FBO capabilities, display included Handling on all active FBOs and suppress duplicate base/map markers; preserve economics and deployment vars.
- [x] Eight tests passed; signed-in FJO dossier from Dashboard and Leaderboard shows EPGD once, Fuel + Handling and one main-hub map marker. Desktop/mobile screenshots verified without overflow or runtime errors; build OK. No database or deployment changes.

## Flight debrief comparisons
- [x] Show frozen planned vs final fuel, time and contribution margin in Logbook and Dispatch, including billing-floor indicators, original diverted contracts and legacy fallbacks.
- [x] Nine calculation tests passed; signed-in real FJO104 debrief opened in Logbook and Dispatch with matching 174.96 SC planned/final, 3.0 gal and 0.35 h. Desktop/mobile screenshots checked with no overflow or runtime errors; build OK. Accounting, ACARS and deployment vars unchanged. Live ACARS savings/floor examples are unavailable on this account and covered by calculation tests instead.

## ACARS reconnect fuel accounting
- [x] Persist observed fuel and cumulative burn per leg; exclude initial PREFLIGHT changes and latch tracking after taxi so reconnect cannot reset it.
- [x] Reconcile verified settlement against cumulative burn, departure/final balance, PIREP and frozen floor; retain refunds, rentals and diverted-leg accounting.
- [x] 156 regression tests passed, including key-checked connect→positions→reconnect→PIREP→tank/ledger readback in isolated SQL, 362→106.3 gal with a restarted 25.7 gal report, preflight menu edits, phase-spoofed refuelling, rentals, continuation and exact manual/guard refunds. Applied columns and function definitions confirmed; build OK, desktop ACARS and deployment vars unchanged. A real simulator crash/reconnect flight remains unverified; no player records repaired or test flights created in the shared database.

## Daily airport fuel markets
- [x] Add bounded daily UTC airport pricing and frozen quote integration, including continuation/FBO prices; preserve ACARS and deployment vars.
- [x] Add admin volatility control (default 0.15, 0–0.50 in 0.01 steps) and departure/destination tankering comparison; 0 restores fixed prices.
- [x] SQL regression tests and signed-in desktop/mobile checks passed: owned EPPW→EPWA shows 7.32 vs 8.38 SC/gal, saving 1.06 SC/gal; Tanker max requotes 28→31 gal, uplift 21.97 SC. Rental EPGD→EPWA shows daily/FBO prices without tankering controls. Admin saved/read back unchanged 0.15, no overflow/runtime errors; build OK. No player flight dispatched, no ACARS desktop flight performed; unchanged frozen-price billing verified by SQL tests.

## Divert & continuation
- [x] Add verified alternate landings, leg cost/tank accounting, locked payload, continuation and abandonment without changing mission deadlines or deployment vars; expired lease return blocked, renewal retains contract lock.
- [x] Add Flight Deck controls for diverted contracts and refuelling the continuation in Dispatch and Crew.
- [x] SQL regression/security tests and signed-in disposable-airline EPGD→EPMB→EPBY passed: 3 PAX retained, 270.58 SC paid only on final arrival. Second EPBY→EPMB divert abandoned through UI, aircraft AVAILABLE at EPMB. Desktop/mobile tank and MTOW panel checked without overflow/runtime errors. Test account/company removed through admin UI; no existing player modified. Actual desktop simulator and Pilot Only flight remain unverified; existing-format key-checked ACARS calls exercised rather than claiming a desktop flight.

## Dashboard global flight board
- [x] Add Global beside Active/Recent using the existing safe, paginated radar feed, with airline/aircraft identity, own-flight badge and UTC ETA; preserve company views and deployment vars.
- [x] Four radar tests passed; signed-in desktop/mobile Global, Active/Recent and manual refresh verified without errors or overflow. Live network returned zero active flights, so airborne live-row verification remains unavailable; supplemental browser-only sample rows verified airline/model, YOU, UTC ETA, READY and automatic 5-second removal/count updates. No player flights created or modified; build OK.

## Administrator account cleanup
- [x] Add admin-only, self-protected company reset/account cleanup with transactional fuel cancellation, foreign-key-safe removal and a tightly scoped ledger DELETE exception.
- [x] Add authenticated reset/delete actions and typed confirmation dialogs in Users & companies; preserve Flight Deck and deployment vars. Personal hangars are excluded from player company mapping; other companies retain deleted pilots' history with attribution detached.
- [x] 35 tests passed including applied SQL cleanup, permission denial, forged scope, fuel/passenger returns and rental retirement. Signed-in disposable company leased C172 (26,050 SC, 1 aircraft), reset to 30,000 SC/0 aircraft and retained Dashboard access; Delete removed it and its Auth identity. Separate No company account deleted through UI. Own account actions hidden; desktop/mobile inspected, no page overflow; build OK. No existing player reset/deleted; active-flight cancellation tested in isolated SQL rather than shared live operations.

## Market licence gates
- [x] Require exact T4+ ratings for leasing and spot rental in both offers/confirmation and transactional acquisition; keep aircraft listed and current rental duration/settlement unchanged.
- [x] 34 tests passed; applied guards confirmed. Signed-in market showed disabled T4–T7 buttons for both modes; all eight direct acquisition requests rejected without changing fleet. Desktop/mobile checked without runtime errors or overflow; build OK. No player acquisition or licence purchase performed.

## Weight-budget planning — stage one
- [x] Added catalogue masses for all nine types and a shared SQL trip-plus-reserve weight budget with 80 kg passengers, bounded passenger/cargo loads, overweight-mission rejection and MTOW landing fees (2.5 SC/t default). Existing discovery/radar and commercial dispatch range limits remain until stage two; payload controls remain until stage three. New unconfigured types fail safely until their masses are configured.
- [x] New quotes freeze trip/reserve gallons, exact density, price and 80% fuel floor; verified ACARS settlement adjusts fuel expense/net before ledger and commission. WEB_MANUAL keeps estimated burn; old dispatched flights retain their quotes. Unused reserve is not billed, cancellation and ingestion protections unchanged. Configuration rows added without overwriting admin tuning; optional seed script preserves defaults in separately imported environments.
- [x] 140 tests passed, including 38 applied-migration integration cases for masses, reserve, cargo, missions, dispatch readback, fuel floor, historical estimates, FBO prices, owner denial and idempotent settlement. Live schema confirmed nine configured types, default settings and denied anonymous helper access. Signed-in EPGD–EPBY Commercial/Ferry quotes read back two weight snapshots, displayed updated landing fees and 0-payload Ferry; no runtime errors/overflow, build OK. No live player flight dispatched/settled or simulator ACARS run; settlement exercised in isolated SQL. Flight Deck and deployment vars unchanged.

## Dashboard radar panorama
- [x] Add a decorative radar sweep and generated night-fjord panorama behind the dashboard header and translucent Home Base; no data or deployment changes.
- [x] Signed-in desktop (1280×1800), current viewport (737×735) and mobile (390×844) checked: image loaded, no overflow or runtime errors, reduced motion stops sweep, Manage bases navigation removes dashboard-only artwork. Preview build OK.

## Flight Deck visual upgrade
- [x] Shared split-flap readouts and read-only owner-scoped operational board beside Fleet; active/recent tabs, refresh, true pilot modes and UTC times. Active query is separate from bounded recent history; no settlement actions added.
- [x] Refresh Index with generated airport-apron imagery and anonymous aggregate telemetry only; no public player flight records or fabricated traffic.
- [x] Add restrained common Flight Deck accents to Dispatch, Logbook, Market, Bases and Radar; preserve controls, economy and deployment vars.
- [x] 37 regression tests passed, preview build OK; signed-in desktop/mobile six-page checks had no runtime errors or page overflow. Recent board showed real arrived/cancelled company flights and freelancer attribution, fleet navigation and refresh worked. Active empty state verified; no currently active flight available, no player flight dispatched. Image loaded; mobile board fits without scrolling sideways.

## Explicit Dispatch flight modes
- [x] Replace the cargo switch with Commercial / All-Cargo / Ferry, preserving existing SQL payloads. All-Cargo starts at 10 kg, Ferry clears cargo and permits an empty dispatch; mode-aware ranges and Ferry recovery block commercial routes beyond the live payload limit.
- [x] 65 tests passed; signed-in King Air modes showed 1350/1800 NM, All-Cargo minimum 10 kg, Ferry quote 0 PAX/0 cargo with enabled dispatch. EPGD → LPPT (1458 NM) offered Ferry recovery and returned a zero-revenue quote. Desktop, 860 px and mobile checked without overflow/runtime errors; build OK. Radar, settlement, database and deployment variables unchanged. No flight dispatched on the player's account.

## Dispatch range discovery — stage one
- [x] Limit nearby/Best Deals/Nearest, exact-code search and alternatives in owner-scoped SQL to the live economy range fraction (default 0.75); preserve 60/40/6 bounds and shared quote/dispatch/settlement/radar behaviour.
- [x] Add Admin Economy input with 0.05 steps, validation and missing-row fallback/upsert; show whole-NM and whole-percent range in Dispatch. Default row added separately from DDL; replayed migrations retain the SQL fallback in unseeded environments.
- [x] 54 tests passed, build OK; signed-in 1800-NM King Air displayed a 1350-NM destination limit, 60 results and working Nearest/selection. Admin saved/read back 0.70 then restored 0.75; mobile has no overflow or runtime errors. Deployment variables unchanged. Ferry, dispatch enforcement and ACARS changes intentionally excluded; this buffer is not a fuel/MTOW guarantee.

## Accessible pilot progression
- [x] Grant baseline T1–T3 to new and existing pilots without removing paid ratings; applied backfill has zero missing baseline profiles. Leasing prices/eligibility and single-flight rental settlement unchanged; no independent freelancer rental system added.
- [x] Allow owners to buy higher ratings directly from their own company, with company-before-profile locks, synchronized obligations, idempotent ledger charges, expenses/dividend accounting and profile payment readouts. Freelancers retain wallet-funded higher training.
- [x] 72 SQL/regression tests passed. Signed-in test owner purchased T4: company 30,000 → 15,000 SC, pilot wallet stayed 0; licence and expense read back through Profile/Dashboard. PC-12 and King Air spot-rental buttons enabled; desktop/mobile checked without overflow or runtime errors, build OK. Deployment variables unchanged. Test company has no in-app deletion path, so its rows were not deleted through SQL; no player funds spent.

## Configurable spot rental rate
- [x] Replace the fixed rental multiplier with live economy configuration, default 0.20; admin editing (0.01–1.00), shared market/confirmation/affordability prices and missing-setting fallback/upsert. Existing single-flight settlement, historical charges and deployment variables unchanged.
- [x] 26 tests passed for default/configured SQL pricing, rounding, admin bounds and acquisition guards. Signed-in Admin saved/read back 0.25; C172 market and confirmation both showed 238 SC; restored 0.20 and verified 190 SC. Desktop/mobile screenshots checked, no overflow or runtime errors, build OK. No rental purchased or flight settled on the player's account.

## Short-hop charter reduction
- [x] Apply database-backed 80 NM / 50% charter rule to the shared quote and cargo fare, freezing exact-distance eligibility/rate in the quote; FBOs, settlement and deployment variables unchanged. Applied definitions and owner-only permissions verified.
- [x] Show the frozen reduced charter amount and short-hop note in Dispatch. 110 tests passed: 50/79.999/80/80.001/120 NM, all seven tiers, frozen settings, cargo, FBOs, nearby/search/alternative previews and existing tip/settlement regressions. Signed-in 11 NM quote showed 32.5 SC/pax and -50% note; 122 NM quote showed full 65 SC/pax, with tile margins matching both quotes. Desktop/mobile screenshots checked, no overflow or runtime errors, build OK. No new live flight dispatched or ACARS hardware tested.

## Dispatch destination profitability
- [x] Add owner-scoped bounded destination estimates using flight_quote_full, plus up to six alternatives within 150 NM; existing search RPCs, settlement, radar and deployment variables unchanged. Alternatives select six nearest eligible ports before quoting/ranking, rather than quoting every airport within the radius.
- [x] Add Best Deals/Nearest sorting, top-three positive deals, revenue/margin readouts and one-click alternatives with current cargo settings; unavailable estimates show their reason rather than a fabricated zero.
- [x] 88 SQL/regression tests passed, including a 49,501-airport fixture, 60/40/6 limits, owner denial, radius/range/runway/tiers/date line, cargo forwarding, FBO savings and sort rules. Signed-in desktop/mobile: 60 results, local sort, PL-0152 estimate exactly matched the full 188.13 SC quote; selecting PL-0018 updated the route; EPBY search returned one result. Alternatives were not requested before selection. No runtime errors or horizontal overflow; build OK.
- [x] Timing measured and limitation reported: first result in development 2.85–2.96 s, 60-result request 524–580 ms, alternatives 125–254 ms. The requested full-page 0.3 s threshold is not achieved; isolated production timing remains unverified.

## World radar activity and tier catalogue
- [x] Add safe paginated worldwide ground/activity aggregates without changing private flight access; anonymous/authenticated grants verified.
- [x] Load up to 500 tier airports plus all priority ports, scoped supplies in batches of 200, and global ground/activity markers; Dispatch, Flight Deck styling and deployment variables unchanged.
- [x] 45 SQL/regression tests passed, including 49,501-airport fixture, 1,203 world ports and API pagination. Signed-in desktop/mobile filters, world ground counts, pulses, passenger gauges and airport details verified without console errors or overflow. Cached tier switch measured 189 ms; warm map navigation 546 ms; first map container 2,588 ms in development, so full-page loading below 0.3 s is not achieved. No active flights available during verification; live aircraft rendering and isolated production timing remain unverified.

## Bounded dispatch and radar airport loading
- [x] Add nearby-airport RPC (60 maximum, reachable own FBO priority) and indexed exact-code/distance search (40 maximum, 250 ms debounce); default T1 exclusion only for aircraft T3–7, explicit filters retained.
- [x] Remove worldwide catalogue/supply pagination and major-port preload; operations load owner-touched airports, radar adds active-flight endpoints in batches of 200 with scoped aggregate supplies.
- [x] 206 tests passed, including production SQL against 49,501 synthetic airports, ownership, runway/range/date-line filters, limits, FBO priority and scoped metrics. Signed-in nearby list returned 60, EPGD search returned 1, EPPW→EPGD quote read back, radar 5-second refresh observed, desktop/mobile checked without overflow or console errors; build OK and deployment variables unchanged. Accessible live database has 7,529 airports and no active flights during verification, so isolated-production timing and live active-flight endpoint rendering were not measured.

## Company FBO ground handling
- [x] Waive half of handling per active owner FBO endpoint, preserve landing/module discounts and frozen historical quotes, and skip zero-value settlement entries.
- [x] Show Company FBO handling savings in Dispatch and free handling on base cards. 58 tests passed, including production SQL for 100/50/0 SC, cargo, closed/foreign FBOs, zero-fee settlement, old quotes, landing-module discounts, passenger tips and leases. Signed-in existing-company quotes verified at origin (7.04 SC) and destination (5.94 SC); desktop/mobile screenshots checked, no overflow or console errors, build OK, deployment variables unchanged. No live flight dispatched or settled on the player's account; zero-fee settlement verified in isolated SQL tests.

## Passenger landing tips
- [x] Add ACARS-only passenger tips with balanced, idempotent ledger posting, frozen database-backed rules and profitability/commission reporting; preserve existing leases and historical settlements.
- [x] Add touchdown and tip breakdown in Dispatch/Logbook and ledger label; 77 tests passed. Signed-in ACARS HTTP report awarded 23.76 SC on 237.57 SC tickets at -61 fpm, duplicate report rejected (409), entry and debrief read back on desktop/mobile; no console errors, build OK, deployment variables unchanged. Real simulator hardware not connected.

## Early lease termination
- [x] Add owner-only atomic termination, rounded deposit penalty, reservation/flight guards and immutable ledger entries; preserve existing contract dates and deployment variables.
- [x] Add confirmation with synchronized balance and fee-aware financial reporting; 36 tests passed including 16 isolated SQL tests for due/future billing, rounding, repeat rejection, ownership, active flights, reservations and unchanged other leases. Signed-in C172 termination verified twice: 750 SC penalty, 2250 SC net refund, retained weekly payment/history, cleared fleet; desktop/mobile confirmation checked. Build OK; isolated 49,000-airport environment not available.

## Civil aviation terminology
- [x] Replace player-facing FOB text with FBO, including legacy descriptions and errors; preserve database identifiers and deployment variables.
- [x] Verify signed-in bases, dashboard, radar, leaderboard and admin plus public information; 19 existing tests passed, build OK. Player-authored company names remain unchanged.

## Global live flight radar
- [x] Add anonymous/authenticated safe active-flight RPC without changing private flights policies.
- [x] Refresh worldwide map/list every 5 seconds, distinguish own flights and show public airline/aircraft telemetry details; radar also permits pilot accounts without companies.
- [x] Verify 15 tests, anonymous RPC, real dispatched flight visible to another account, owner badge, automatic cancellation removal and desktop/mobile map. Live airborne GPS covered by unit tests; no real simulator connected. Deployment variables unchanged.

## Single-flight rentals and acquisition confirmations
- [x] Add atomic tier-checked rentals at 37% of weekly rate, no deposit/weekly billing, retirement after settlement or cancellation.
- [x] Add shared Lease/Rent/Buy confirmation, rental fleet labels and accurate rental operating expenses.
- [x] Verify 20 tests, signed-in rental acquisition, missing-licence rejection, cancellation at origin and completion at destination, retained logbook/ledger, desktop/mobile confirmation; deployment variables unchanged. Real ACARS PIREP and isolated production not exercised.

## Fuel guidance and global radar activity
- [x] Explain pay-as-you-burn and live configured reserve in Dispatch without changing settlement; refresh quote when reserve changes.
- [x] Include all globally active airports in bounded catalogue batches; keep other companies' flight details private.
- [x] Verify 11 tests, signed-in route quote and mobile note (no overflow), and EPBY global count (6 operations including another company); build OK, deployment variables unchanged. Isolated production database not accessible for verification.

## Recruitment commission settings
- [x] Add admin-editable roster/freelance default rates and ranges, shared with recruitment validation; preserve dispatched-flight commission snapshots.
- [x] Verify signed-in admin save/readback and recruitment range updates; 16 tests passed, admin-only economy INSERT/UPDATE policies checked, original values restored.

## Worldwide aircraft registration
- [x] Fill country catalogue without overwriting existing rules; add VP- fallback in acquisition and market UI. Schema migration plus separate replayable data backfill for isolated databases.
- [x] Verify catalogue coverage (280 rules, no uncovered airports in accessible database), requested mappings, fallback tests and signed-in market controls; C172 lease enabled without purchasing.

## PILOT_ONLY account handling
- [x] Verify optional company reads, career-aware home/sign-in routing and admin navigation without an airline (signed-in PILOT_ONLY admin; 68 tests passed).

## Flight Logbook
- [x] Add completed-flight page and navigation with aircraft filtering, including retired aircraft, without database changes.
- [x] Verify settled results, flight-hour conversion, signed-in filtering and mobile layout.

- [x] Translate all Phase 1 screens and notifications into English.
- [x] Apply bottle-green, mint/sage and amber theme through shared tokens.
- [x] Verify public and signed-in screens at desktop and mobile sizes.

## Phase 2 — Economy, Dispatch & Radar
- [x] Smooth Coins currency and editable economy/aircraft configuration.
- [x] Import European airports and runways with provenance and unknown-data handling.
- [x] Passenger pools, pure economy rules and transactional dispatch/settlement.
- [x] Dispatch screen and isolated web simulation with ACARS-ready contracts.
- [x] Interactive radar, airport/flight popouts and selected-aircraft range filter.
- [x] Verify signed-in flight-to-ledger flow, security, tests and mobile layouts.

## Admin & operational radar
- [x] Protected admin economy, aircraft catalogue and player/company directory.
- [x] Configurable airport fuel capacity, development scaling and 10% hourly refill, reserved at dispatch.
- [x] Military paved-runway airport import, operational popups, PAX rings, activity pulses, legend and layer controls.
- [x] Verify admin/non-admin permissions, edits, fuel rules and responsive radar.

## Phase 3 — Fleet, profitability & fuel
- [x] Fuel quantities in US gal, lb and kg with fuel-specific density.
- [x] Fixed-term leases, weekly billing, return and 5% renewal discount.
- [x] Aircraft financial detail with daily lease allocation and operating costs.
- [x] Decimal admin steps and larger, distinctly colored radar PAX gauges.
- [x] Verify signed-in flows, economic rules and radar readability.

## Fleet purchase & test operations
- [x] Independent radar category and Size/Tier filters with multi-selection.
- [x] Country-aware unique registrations, owned aircraft purchase and editable catalogue prices.
- [x] Daily company operating results chart replacing the fleet tile.
- [x] Enabled accelerated web simulation with start and automatic test settlement.
- [x] Verify purchases, uniqueness, filters and complete test-flight settlement.

## Charter surcharge tuning
- [x] Configure 65/50/35/20/0 SC per passenger for aircraft Tiers 1–7 and expose grouped ADMIN inputs.
- [x] Show distance fare and charter surcharge beside Dispatch ticket revenue; verify rules and signed-in views.

## Transaction history readability
- [x] Add registration, route and short flight ID to new settlements and resolve historical flight references without editing the ledger.
- [x] Add aircraft filtering including returned aircraft, applied before the transaction limit.
- [x] Verify signed-in history, filtering, mobile overflow and settlement description definition; identity tests passed.

## Flight numbers
- [x] Add company-sequenced flight numbers, backfill previous flights and accept a player override at dispatch.
- [x] Show flight number, registration and route in operations, radar and transaction history.
- [x] Verify numbering, dispatch overrides, settlement history and signed-in views.
- [x] CR-52: flight numbers can repeat (e.g. a daily airline route); unique only among active flights of a company (DISPATCHED/EN_ROUTE/DIVERTED) via partial unique index, pre-checked in /dispatch from cached flights; new numbers 3–8 chars (board XXXNNNNN), SimBrief numbers cut to 8; history, settlements and ACARS stay keyed by flight id (docs/sql/0136, 0136b).

## FOBs & financial obligations
- [x] Align Dispatch destination and flight-number fields.
- [x] Main and up to two satellite FOBs, paid modules and frozen operational discounts.
- [x] Weekly obligations, financial health, acquisition restrictions and controlled restructuring.
- [x] Bases page, dashboard status and radar base markers.
- [x] Editable FOB/health settings and confirmed admin airport stock reset; non-admin denial and active-flight guard verified without resetting the shared world.
- [x] Verify signed-in investment, discounted flight settlement, billing idempotency, insolvency recovery, permissions and mobile views.

## Rules & company leaderboard
- [x] Add English rules modal and discreet donation control.
- [x] Add safe aggregate company leaderboard, net-worth valuation and previous-week rank movement (first-read UTC weekly snapshots).
- [x] Add administrator-only supporter switch and public supporter badges.
- [x] Verify ranking calculations against owner records, private-field exclusion, non-admin denial, supporter toggle/restore and desktop/mobile flows.
- [x] /profile (ACARS key, SimBrief, career, type ratings, roster/recruitment); Dashboard ACARS card removed, status dot in top bar
- [x] Career choice (Airline owner / Pilot only at 0 SC); Airlines/Pilots leaderboard tabs
- [x] ACARS hardening: 3 s rate limit, position/fuel plausibility, duplicate PIREP rejection

- [x] Pilot roster/freelance flights with reservation and commission split
- [x] Freelance job board (Crew ops)
- [x] Airline stakes with 7-day lock and weekly dividends
- [x] Personal hangar (one Tier 1–3 aircraft)
- [x] Cargo (belly + All-Cargo), airport cargo pools, admin cargo rules
- [x] Special Missions board (MEDEVAC / AOG) with deadlines and 50% late penalty
- [x] Homepage guide with live world telemetry
- [x] ACARS live mode in Dispatch, emergency Cancel flight, /acars/active resume endpoint
- [x] Hide disabled simulation controls from non-admin players; use real GPS on radar.
- [x] Add 30-minute ACARS reconnect window and persistent Crew onboarding hint; unit tests and signed-in pages checked, real simulator reconnect not available in sandbox.
- [x] Verify catalogue leasing changes against affordability, existing contracts and acquisition guards; C172 available in signed-in market, BE58 requires 11,600 SC. Exact reported-player error requested.
- [x] Expose every non-financial acquisition blocker; signed-in term validation and enabled C172 verified.
- [x] Identify Canadian registration coverage gap for CYYR; support both CA and Canada imports without altering lease prices.

- [x] Spot rental: pilot-chosen Target Fuel counted against MTOW, SimBrief sync, divert continuation, zero-cost ACARS ramp sync, clear fuel guidance

- [x] Dispatch fuel/W&B: kg/lbs and gal/ltr switch (remembered), dual-unit readouts, rule text behind amber (i) popovers

- [x] Special missions: abandon before dispatch (back to board), auto-release after missed deadline with no flight, accept only with a fleet aircraft able to carry the cargo, rules behind (i)
- [x] CR-11 Urgent Charter Missions coded (0089 awaits manual deploy)
- [x] CR-06 Maintenance & AOG coded (0090 awaits manual deploy)

- [x] CR-12 Spot Rental airframe pool reuse (docs/sql/0091 — manual deploy after 0090)

## Phase 1 — CR-38 / CR-42 / CR-39
- [x] Freeze Remote revenue incentives in the shared SQL quote and preserve local PAX/cargo slider prices.
- [x] Balance T1–T2 destination buckets and add zero-query All / Paved only / T2+ filters.

- [x] Egress & Keyset Pagination (`docs/sql/0113_egress_keyset_logbook_finances_radar.sql` — deployed to PROD): keyset cursor Logbook, slim Finances report RPCs, paginated transaction history, on-demand radar route.

- [x] Refund unused full days of prepaid lease rent and display the authoritative breakdown.
- [x] Run isolated SQL and focused frontend tests, inspect compilation and review changes.
- [x] 0110, 0111 and 0112 deployed to PROD.

##  CR-41: 8 Specialization Leagues & Category Leaderboards (feature complete) 
- [x] (`docs/sql/0114_cr41_specialization_leagues.sql` — deployed to PROD only): 
- [x] Categories for leaderboard specs|: Bush Master, Globetrotter, GA, Bizjet, Regional, Longhaul, Cargo, Smooth Landing (🧈 Butter Boss by Tier) with 15-min snapshot cache.
- [x] (`docs/sql/0116_cr41_leagues_safeupdate_fix.sql` = deployed to PROD only) CR-41 Hotfix

## CR-43 — Dedicated Freighter Fleet & Isolated Cargo Economy
- [x] Add replayable manual SQL 0115: `aircraft_types.is_freighter` (CHECK pax = 0) and 9 freighters — C208F, BN2PF (T2), DHC6F (T3), AT76F (T5), B738F, B752F (T6), B763F, MD11F, B77LF (T7); prices, weekly rates and deposits = passenger counterpart × 1.10.
- [x] Isolated freighter terminal `airport_freighter_pools` with `freighter_capacity()`/`freighter_stock()`: Size 1–7 = 1.5/2.5/4/6/25/65/135 t (× development level), own refill `freighter_refill_per_hour` 0.03; passenger belly pool and its refill untouched.
- [x] `flight_quote_freighter()`: forced All-Cargo, catalogue capacity without `all_cargo_capacity_bonus`, `freighter_rate_ratio_by_tier` [1.00, 0.90, 0.90, 1.00, 1.41, 1.17, 1.00], degressive rate above 25 t (×0.475), short-hop scaling (min 0.5), −40% cargo airport fees; CR-18/33 market and CR-38 remote boost unchanged. All values admin-editable in `economy_config`.
- [x] Retire the All-Cargo seat-removal conversion for passenger aircraft on new quotes/dispatches (quote clamps to 0 kg, dispatch rejects); belly cargo, Ferry and AOG/MEDEVAC mission cabin bonus for PAX unchanged. Frozen quotes and settled flights never recalculated.
- [x] Terminal bookkeeping: dispatch debits, cancellation credits exactly once (trigger); `acars_invalidate` no longer credits freighter cargo to the passenger pool. Freighter missions use catalogue capacity; Route Board picks ideal airport size from cargo_kg.
- [x] Calibrated on PROD catalogue/economy with the real quote functions: at full hub-to-hub load freighters earn +15–21% vs passenger counterparts with full cabin + belly (e.g. B77LF ~93k vs B77W ~78k SC/h), parity at ~85% load, below PAX at ~70%.
- [x] UI: /market FREIGHTER badge and local All | Passenger | Freighters filter (localStorage, no extra queries); /dispatch Freighter/Ferry modes for freighters, Commercial/Ferry for PAX, no PAX slider, freighter terminal stock (10-min cache); missions use freighter capacity without bonus.
- [x] Verified locally on PostgreSQL 16 with all migrations to 0114 + PROD data: 3× replay (idempotent), 25/25 functional tests, PAX quote regression identical, `tsc --noEmit` clean, 48/48 related unit tests. Live ACARS freighter flight and browser UI not yet tested.
- [x] CR-41 leagues work unchanged: freighters count to Cargo (by kg), Butter Boss by tier; AT76F → Regional, T6/T7 → Longhaul.

## CR-48 — Aircraft Ownership Privileges & ROI Rebalance

- [x] `docs/sql/0127_cr48_ownership_roi.sql` (manual, replayable, 13 anchor patches `/*CR48:*/`). Catalogue A′ for new contracts: T2–T4 price down to 350 weeks of rent, T5–T7 price down / rent up to 260–300 weeks; running leases keep frozen rates, renewals capped at +25% (`lease_renewal_max_increase_pct`).
- [x] Depreciation 0.5%/100 h, floor 40%; net worth from acquisition basis (`aircraft_book_value`); broker buyback from min(market, book).
- [x] Owned privileges: no lessor hull insurance (LEASED pays `lease_hull_insurance_pct` 4% of revenue, frozen in quote, `LEASE_INSURANCE` at settlement); Maintenance Bay 35% owned / 15% leased; broker buyback 90% + 3/2 pp for current C/D-check (max 95%, 14-day cooldown); Winglets/Avionics retrofit −4% fuel price (≈ 250 h payback); 24-char nickname.
- [x] Exploit fixes: tier licence on new and used purchases (E3), used-market band 0.90–1.10 (E2), broker market rerolled; ledger CHECK now allows MAINTENANCE / RENTAL_DAMAGE (A/C/D-checks were failing).
- [x] UI: OwnershipPanel in aircraft details (data from `aircraft_finance`, no new list queries), nickname on fleet cards, insurance/retrofit rows in Dispatch. Local PostgreSQL 16, all 121 migrations + PROD catalogue: 45/45 tests; `tsc` clean.
- [x] 0127 deployed to PROD (13 `/*CR48:*/` markers, verified 2026-12-10).
- [ ] Review T5–T7 rents after the first real jet flights.

## CR-47 — Real-World Crisis Missions (USGS + NASA EONET)

- [x] `docs/sql/0126_cr47_world_crisis_missions.sql` (manual, replayable, anchor patches `/*CR47:*/`): pg_cron `smoothsky-crisis-fetch` (0 */6) queues pg_net GETs of USGS `4.5_week` + EONET open events; `smoothsky-crisis-ingest` (15 */6) parses `net._http_response` in SQL. No browser fetch, no Worker change, no secrets.
- [x] `world_events` (UNIQUE source+external_id, USGS `ids` overlap via GIN `alt_ids`, 100 NM same-kind clustering, caps 3 new/run and 6 active, 7-day window) + `world_event_fetches` log; both RLS without player policies.
- [x] Scale fits the event: wildfire → 2–3 RELIEF 0.7–1.3 t from 40–250 NM (C208 class); quake T1 2 MEDEVAC + RELIEF, T2 + 2 regional relay tranches (3–9 t, hub 800–1800 NM), T3 + small/medium tranches and a heavy one (40–90 t only to a 10,000 ft runway, else 30–50 t to an 8,000 ft gateway); volcano RELIEF + MEDEVAC; storm/flood RELIEF + regional relay.
- [x] New `special_missions.category` RELIEF (AOG mechanics), relay `cargo_category` HUMANITARIAN; payouts frozen at creation (× `crisis_reward_multiplier` 1.5, bulk tranches on the CR-43 degressive curve). USGS revisions update the event only.
- [x] Crisis missions excluded from `refresh_special_missions` / `coop_sweep` targets; Contract Hunter counts RELIEF as 5th tile; admin `crisis_hide_event(id)`.
- [x] UI: LIVE CRISIS badge in /missions (Relief tab) and Relay board from existing queries (`crisis_tag`); dashboard “Breaking” strip via `get_crisis_headlines()` (≤ 3 rows, staleTime 30 min, no polling). Local PostgreSQL 16 with PROD definitions: 44/44 ingest + 29/29 e2e/privilege tests, CR-32 regression 49/49, `tsc` clean.

## CR-32 — Cooperative Missions & Multi-Leg Relay Freight

- [x] - (`docs/sql/0117_cr32_coop_relay_freight.sql` (manual, replayable, anchor patches 
- [x] - relay contracts paid by great-circle High-Water Mark progress, 65/35 escrow, hub fee refund, leg + technical-stop sectors, ROFR, timeouts, 
- [x] - share limits as coop_* economy_config sliders, touchdown thresholds in operating_rules (G behind coop_touchdown_g_enabled, default OFF).
- [x] - /missions → Relay Freight tab (RelayBoard.tsx, keyset board, 10 min staleTime, no polling). Local PostgreSQL with PROD function definitions: 49/49 scenario tests; tsc OK.
- [x] - Run 0117 on DEV then PROD (manual) — then deploy the frontend. Calibrate coop_reward_sc_per_t_nm after the first real relay flights.
- [x] - Follow-ups: tonnage league "Freight MT" (CR-41 extension), ACARS landing_g.

## Pre-1.0 Step 1 — Airframe logbook, pilot career card, league badges (0128)
- [x] `docs/sql/0128_pre10_airframe_career_badges.sql` (manual, replayable, anchor patches `/*P10:*/`): slim `flight_career_facts` (no JSONB) filled by a deferred constraint trigger at the COMMIT of settlement; landing grade frozen at ingest from `operating_rules` (butter/smooth) and `spot_rental_hard_landing_fpm` (hard); one-time backfill with today's thresholds. Settlement, ACARS, ledger and settled flights unchanged; an ingest error never blocks settlement.
- [x] Hours, flights and distance count every settled flight; touchdowns, grades, countries and records count ACARS only (|V/S| 5–5000 fpm).
- [x] `aircraft_finance.history` (same request as before): anonymous since-new airframe totals + this airline's in-fleet totals, grades and last 5 flights (previous owners' and renters' routes are never shown).
- [x] `get_public_company_profile`: `league_badges` (TOP-3), `butter_tiers`, `leagues_as_of` read from the CR-41 snapshot without refreshing it.
- [x] `get_my_pilot_career()` (own flights by `operator_id`, freelance included): /profile Pilot career card (30-min cache, no polling) and a landing note in the arrival toast (one ~0.4 KB read per observed arrival; operational board query unchanged).
- [x] Local PostgreSQL 16 with all migrations to 0127 + PROD definitions: 47/47 tests (3× replay, backfill incl. NULL operator_id fallback, real `settle_flight` trigger path, rollback, frozen grades, non-blocking ingest, freelancer, privacy, permissions, Dossier without league refresh); `tsc --noEmit` clean; 31 related unit tests.
- [x] 0128 run on PROD (manual); frontend on main.

## Pilot's Guide — /guide (Pilot's Operations Manual)
- [x] Replace the legacy "SmoothSky rules" modal (`GameInfo.tsx`, deleted) with the `/guide` page; the top-bar (i) button in `AppShell.tsx` now links there (tooltip "Pilot's Guide", active state on /guide). The disabled "Support SmoothSky (Donate)" button is removed, not carried over.
- [x] Five Flight Deck chapters in English (`?ch=` deep links): First Flight & ACARS; Fleet: Leasing vs. Ownership; Fuel, Maintenance & Vacation; FBO Network & Hub Strategy; Freighters, Missions & Leagues. Only mechanics present in main are described (Pre-1.0 league badges + Pilot career card (0128), CR-30, CR-43, CR-44, CR-46, CR-47, CR-48, CR-32, CR-35, CR-41/41b, Solari FIDS).
- [x] No raw percentages, rates, prices or formulas from `economy_config` / `operating_rules`: rules are explained in words, live numbers stay in the screens that quote them.
- [x] 100% static: zero Supabase queries, server functions or polling in the page (AppShell keeps its existing cached shell queries). `tsc --noEmit` clean, `vite build` OK. No SQL.
- [ ] Manual signed-in visual check (desktop + mobile chapter bar).

## Landing page refresh — "No grind. Real stakes." (`/`)
- [x] Rewrite everything below the hero and World traffic board in `src/routes/index.tsx` (both kept as they were; container widened to 1320 px to use the sides). New order: Live crisis strip (CR-47) → "No grind. Real stakes." (Easy to start / Hard to master) → One shared world (9 cards: careers, economy, fleet/CR-48, freighters/CR-43, missions, relay/CR-32, FBO+HQ/CR-44/46, MRO, ACARS+radar) → 5-step first-flight checklist → CTA + Discord.
- [x] Removed outdated claims: X-Plane 11, debt reset / 30-day starter grant, "twelve missions always live", raw lease/deposit percentages, leaderboard CTA behind login. Airports quoted as 31,000+ (the flap board stays live). No raw rates from `economy_config`; macOS and X-Plane 11 stay off the page until ACARS 1.3 ships them.
- [x] Static: no new Supabase queries, server functions or polling (only the existing `getWorldTelemetry` loader and session check). `tsc --noEmit` clean, `vite build` OK. No SQL.
- [ ] Re-add X-Plane 11 / macOS to the copy when ACARS 1.3 is released.


- [x] Step 2: CR-46 — HQ relocation & satellite FBO decommissioning (0129 run on PROD).
- [x] Step 3: CR-35 (0131 run on PROD, frontend deployed) — public FBO registry on Live Radar (will reuse the CR-44 Airport panel as a pop-out instead of the bottom table).
- [x] CR-44 — Airport Diagram (EFB, baked once in the Worker/R2) — 0130 run on PROD, see below.

## CR-50 — Local Ops (missions near active pilots) + G3 mission-board egress + Dashboard Community Board

- [x] `docs/sql/0132_cr50_local_ops.sql` (manual, replayable, anchor patch `/*CR50:count*/`): `local_ops_templates` (16 English templates: MEDEVAC vaccines/organ/antivenom/blood, AOG harvester/turbine/ferry/prop governor/telecom, VIP & group charters: school trip, junior team, wedding, choir, anglers, survey crew, shift change), texts frozen into `special_missions.local_title/local_story` at creation.
- [x] pg_cron `smoothsky-local-ops` (40 */3) → `local_ops_spawn()`: hotspot = each airline owner's latest ACARS landing in 48 h (personal companies and non-ACARS excluded); origin 25–120 NM from it (never the hotspot, HQ or own active FBO, no other OPEN mission there, 14-day template cooldown per airport, recently used templates nearby picked last); standard payouts (no crisis multiplier), 24 h board life, caps 30 open / 2 per area / 10 hotspots per run. Ordinary MEDEVAC/AOG/CHARTER rows: accept, dispatch, settlement, late penalty and Contract Hunter unchanged; excluded from the `refresh_special_missions` open target.
- [x] G3: `get_mission_board()` (authenticated, one slim jsonb) replaces `select('*')` + a `refresh_special_missions` call on every /missions view: refresh at most once per 120 s (singleton row lock), expired offers hidden, crisis first then nearest to the caller's airline aircraft (`near_nm`, `near_registration`), own ACCEPTED + last 10 COMPLETED. Client `missionsQuery` staleTime 10 min, no focus/reconnect refetch, shared by /missions and the Dashboard.
- [x] /missions: LOCAL OPS label, story and "NM from <registration>" on rows; `?mission=<id>` deep link highlights and opens the offer.
- [x] Dashboard: `CommunityBoard.tsx` — "LOCAL DISPATCH · COMMUNITY BOARD", one row of 4 notes (nearest non-crisis offers, nearest anywhere when nothing is close) in a gunmetal frame between the KPI row and Fleet / Operational flights, popover details + "Open in Missions"; decorative propeller blade (pointer-events none, hidden below md). BREAKING strip, KPI cards, Fleet carousel and Operational flights unchanged.
- [x] Local PostgreSQL 16 with migrations to 0131: 43/43 tests (3× replay + replay with data, hotspot rules, ring/runway/size, caps, cooldown, variety, refresh target, board privacy/sort/throttle/expiry, permissions, accept via unchanged RPC); `tsc --noEmit` clean, `vite build` OK.
- [x] 0132 run on PROD, frontend deployed (2026-12-11).
- [x] UI follow-up (frontend only, no SQL): notice board 2/3 beside Operational flights 1/3, Fleet 1/3 beside Transaction history 2/3; offers farther than 150 NM greyed; larger propeller blade. Transaction history: compact `MM/DD HH:mm` stamps (full time in tooltip), Dashboard preview of 8 rows (one small keyset read instead of 20-row pages), "Show more" opens `TransactionHistoryPanel` modal with Newer/Older keyset pages of 25 (cursor stack on `transaction_history_page`, no offset, reads only while open; Accounts column in the modal).
- [x] UI round 3 (frontend only): stationary Dashboard — Operational flights widget fixed height with 2 flights, "Expand for full view · N more" footer opens the departures board and refreshes it; refresh spinner and header Board button removed, Flight operations moved into the Active / Recent / Global row; Global view polls only while Expand is open (company active-flight check for the arrival sync unchanged). Notice board stretches to the widget's height with 6 notes in two staggered rows, tilt/offset/pin derived from the mission id (stable). Transaction rows single-line (description truncated, full text in tooltip). Target: 1920×1080 browser with a short scroll for the bottom of Fleet / history; phones not a target.
- [ ] Manual signed-in visual check of the UI rounds.

## CR-49 — Disaster Relief Airlift (community goal on CR-47 events)

- [x] Decisions (Maciek, 2026-12-11): D1 smooth solo curve (full bonus up to 40 % share of the bar, linear to 50 % at 100 %), D2 dynamic pool = 25 % of the creditable payout of qualifying flights, D3 one open Airlift flight per pilot + max 25 % of the goal reserved per flight, D4 50/75/100 % of the goal unlock 25/50/100 % of the pool + one 24 h extension at ≥ 75 %, D5 no multi-account monitoring (no SC channel between players; grouping per `companies.user_id`), D6 Pioneer top 3 by qualifying flights. Supply web: the n-th flight of one pilot from the same region (30 NM) counts 100/75/50/25 %.
- [x] `docs/sql/0133_cr49_airlift.sql` (manual, replayable; requires 0105, 0117, 0118, 0126, 0128, 0132): tables `crisis_airlifts`, `crisis_airlift_zone_airports`, `crisis_airlift_flights`, `crisis_airlift_bonuses`, `airlift_badges` (server-only); ledger type `AIRLIFT_BONUS`; cron `smoothsky-airlift-tick` (*/15) opens an Airlift for a tier-3 quake/storm (SUPPLY_KG) or a big wildfire (EVAC_PAX) of the last 24 h, extends / finalises; `airlift_admin_open` for any event.
- [x] No opt-in: AFTER INSERT trigger enlists matching ACARS dispatches (reservation under the Airlift row lock, never blocks a dispatch); cancel/recall/abandon releases once; deferred settlement trigger credits ACARS landings by the deadline without review flags, with the full track and an intact load. Frozen quotes and settlements are never written. RELIEF / MEDEVAC missions and HUMANITARIAN relay tranches of the same event feed the bar without a bonus share.
- [x] Finalisation: one `AIRLIFT_BONUS` ledger row per company (posted as the owner, idempotency key `airlift:<id>:bonus:<company>`, floor to the cent so the sum never exceeds the pool); PARTICIPANT / PIONEER badges only on success. Contract Hunter gets an AIRLIFT tile (anchor patches `/*CR49:kind|payout|sort*/`), the public dossier carries `airlift_badges` (`/*CR49:badges*/`).
- [x] Frontend: `AirliftPanel` on /missions (progress with in-the-air share and 50/75 % marks, zone airports, rules hint, own deliveries with weight and rejection reasons, SVG supply web, contributors dialog on click), Airlift line with progress in the Dashboard BREAKING strip, `AirliftDispatchHint` in /dispatch (computed from the cached board), Airlift badges in the dossier, ledger label. One `get_airlift_board()` read (~2 KB, staleTime 5 min, no polling, refreshed by own arrivals via `dashboardRefreshKeys`).
- [x] Local PostgreSQL 16: 93/93 tests (3× replay, opening, zone, enlisting and every rejection reason, cancel release once, goal reservation, decay/floor per pilot and region, divert origin frozen, RELIEF and relay credit, goal reached with a reservation airborne, finalise once, D1/D4 maths, badges, Contract Hunter, dossier, cooldown, EVAC, extension, PARTIAL, HIDDEN, admin open, tick self-heal, permissions, ledger chain); CR-50 suite 43/43 with 0133; `tsc --noEmit` clean, `vite build` OK.
- [x] 0133 run on PROD, frontend deployed (2026-12-11).
- [x] UI: Airlift is its own tab on /missions, always visible (idle state with the rules when no Airlift is active; tab label `Airlift · LIVE n%` while one runs); Dashboard strip and dispatch hint deep-link `/missions?tab=AIRLIFT`.
- [ ] Manual signed-in visual check at the first real Airlift.

## Scalability audit (2026-12-11) — hot paths without full-history scans
- [x] Audit report: `audits/scalability-2026-12-11/RAPORT_skalowalnosc_db.md` (no GPS track is stored: `acars_position` overwrites `telemetry.live`; no retroactive telemetry pruning; PROD: 7.3 KB/flight, 97% HOT updates).
- [x] Frontend: `getOperations` (Dispatch/Radar, 30 s while a flight is active) filters flights/fleet by the caller's own company ids and the balance by the airline id instead of relying on RLS alone (was a Seq Scan of `flights` and a full backward ledger walk for idle players).
- [x] `docs/sql/0135_scalability_hot_paths.sql` (manual, replayable, anchor patches `/*S135:*/`): company + pilot leaderboards served from a 15-min snapshot (`leaderboard_snapshot_refresh`, try-lock, unchanged `leaderboard_totals()` maths, weekly rank snapshot unchanged); `aircraft_finance` ledger lookup via `reference = ANY(...)`; Dossier recent flights via the 0113 keyset index; `get_live_radar_flights.route_waypoints` → NULL (route comes from `get_live_radar_route`); RLS policies with `(select auth.uid())`; pg_cron `smoothsky-cron-history-cleanup` (14 days).
- [x] `docs/sql/0135b_scalability_indexes_concurrently.sql` (run statement by statement): `idx_company_ledger_company_reference`, `idx_flights_recent_done` (Dashboard recent board), drop duplicate `company_ledger_company_idx`.
- [x] Local PostgreSQL 16 with all repo migrations (0000–0134) + 30k flights / 117k ledger rows: 3× replay, leaderboard / weekly ranks / pilots / aircraft_finance / Dossier byte-identical before vs after (only radar route → NULL), new indexes used, snapshot tables and refresh not reachable by anon/authenticated; `tsc --noEmit` clean.
- [x] 0135 and 0135b run on PROD (2026-12-11; 0135 radar anchor made whitespace-tolerant after the first attempt rolled back). Frontend push pending.

## Post-1.0 backlog
- [ ] CR-45 — Commercial FBO tiers & guest revenue → designed with CR-80 (SC flow guard), see the CR-45 / CR-80 section; waiting for PROD.
- [x] Donation link (2026-12-20, after CR-86): Ko-fi https://ko-fi.com/smoothsky via `src/lib/support.ts`; top-bar "♥ Support" for players without the badge (`SupportLink`), "Supporting SmoothSky" note in /guide with a link to `/supporter-terms`, landing footer link. Static links only, no SQL. (CR-88 adds the Admin ON/OFF switch for visibility.) Badge stays manual (Admin → Users & companies); no economic advantage; refunds per `/supporter-terms`. Known gap: pilot-only accounts without a company cannot hold the badge (the link text says airline owners).
- [ ] Verify and apply repair in the user's isolated 49,000-airport database — current development and production query tools both return the 7,529-airport database without CYYR.
- [ ] Full historical rental type attribution and realized FBO/MRO/feeder ROI require owner-safe historical identity/savings snapshots; current report retains unidentified entries and labels plan savings rather than inventing results.

## CR-44 — Airport Diagram (EFB) on /bases + Traffic summary
- [x] `docs/sql/0130_cr44_airport_diagram.sql` (manual, replayable, read-only): `airport_diagram_anchor(icao)` (anon+authenticated; catalogue row + `eligible` = active FBO exists, no owner/finance data) and `airport_traffic_summary(icao, days)` (authenticated only; one jsonb ≤ ~25 rows: top-5 operators/types from COMPLETED flights of the last 30 days, FBO companies at the airport; names/ICAO codes only, personal companies fall into "Other"), plus two partial indexes `idx_flights_cr44_{dest,orig}_done` (INCLUDE company_id, aircraft_id).
- [x] "Bake once, serve forever": `GET /api/public/airport-diagram/:icao` → edge Cache API → R2 `AIRPORT_DIAGRAMS` → anchor RPC → Overpass (server-side only, private.coffee first, overpass-api.de fallback, `OVERPASS_URLS` override, 22 s timeout, one in-flight bake per ICAO). Only airports with an active FBO are ever baked; failures are cached 15 min and never stored. R2 is optional (without it: edge cache + browser cache only).
- [x] Normalizer (`airport-diagram-geo.ts`): local-metre integer geometry (runways with labelled ends, taxiways, aprons, helipads, gate/stand counts), Douglas–Peucker, ≤ 9 000 points, typically 5–20 KB. Browser: `localStorage` LRU (40 airports, 90 days; 7 days for "OSM has nothing"), `staleTime: Infinity`, no polling; schematic runway from `airports` as fallback (orientation unknown → drawn west–east and labelled).
- [x] /bases: base cards (1/3) + Airport panel (2/3, sticky) for the selected base (default HQ): north-up SVG, TWY/Gates/Stands/Elev counters, runway list, "© OpenStreetMap contributors". Traffic section is collapsed and fetches only when opened (`staleTime` 15 min).
- [x] CR-46 UI on the same page: "Relocate HQ here" / "Move HQ here", "Schedule closure" (96 h countdown, Cancel closure), amber explanations for every blocked HQ move (no Satellite yet, vacation, finances, cooldown, base closing).
- [x] Deploy order: create R2 bucket `smoothsky-airport-diagrams` → run 0130 on PROD → `git apply cr44_bases.patch` + push (wrangler.jsonc binds the bucket; a missing bucket fails the Cloudflare deploy).
- [x] CR-35 public FBO registry on /radar: `docs/sql/0131_cr35_public_fbo_registry.sql` (read-only, authenticated only): `public_fbo_registry()` (one row per airport with an active non-personal FBO: icao,name,lat,lon,elev,n,hq,fuel,mx — no company/finance data, no decommission dates) and `public_fbo_airport(icao)` (≤ 20 companies, loaded on click) + partial index `idx_company_fobs_cr35_active_airport`. Client: `fbo-registry.ts` (staleTime 15 min, no polling, only while the "FBO registry" layer is on), own `fboLayer` in `RadarMap.tsx`, `FboRegistryPanel.tsx` (companies + CR-44 Airport panel) under the map.
- [ ] Follow-ups: CR-45 services legend; optional `airports.primary_runway_hdg` for rotated schematics.
- [x] CR-44 client-assisted bake: when the Worker's own Overpass attempt fails (public instances often block Cloudflare IPs) `GET` answers 502 with `anchor {lat, lon, radius_m}` (only for airports with an active FBO) and pauses server-side Overpass for 15 min (`OVERPASS_SERVER_BAKE=off` disables it). The first player's browser queries Overpass itself, normalizes with the same `normalizeOverpass`, and `POST`s the diagram (signed-in users only, ≤ 150 KB, strict rebuild/validation in `airport-diagram-validate.ts`, longest runway must match the catalogue, create-if-absent in R2 `diagrams/v1/:icao.json`, `by:"client"`). Everyone after gets it from R2. Browser retries are limited to one per airport per 30 min.
- [x] CR-44 fast Overpass: both the Worker and the browser now use one plain bounding-box query (`[out:json][timeout:12][bbox:…]`, `way[aeroway~runway|taxiway|apron|helipad]` + `node[aeroway~gate|parking_position]`, `out tags geom qt`) instead of `around:` / `area` (504 on overpass-api.de). No `relation`, no recursion; empty result → one retry with a box twice as wide. Browser chain: overpass-api.de → overpass.kumi.systems → overpass.private.coffee, each with its own 18 s signal, 429/504/network errors move on to the next.
- [x] CR-44 Overpass diagnostics (`overpass-reply.ts`, shared by Worker and browser): every failure now carries the real reason (HTTP status plus the text of the error page, e.g. `HTTP 521 — Web server is down`, or the XML `Error: runtime error: Query timed out`); a reply with a limit remark (timeout / out of memory / rate limit) is rejected even when it contains elements, so a partial diagram is never baked or uploaded.
- [x] CR-44 runway merge: collinear OSM runway fragments (≤ 30 m gap/offset, bearing within 8°) are joined into one runway (`mergeRunways`, applied when baking and again at display so diagrams already stored in R2/localStorage are fixed without re-baking); runway titles list the lower designator first (`09-27`).
- [x] CR-44 Overpass mirrors hotfix (12.12): on 11.12 all public Overpass instances failed at once (overpass-api.de 521; private.coffee = kumi.systems, one operator, broken DB; maps.vk.com 504), so no new airport could be baked. New `src/lib/overpass-mirrors.ts` (shared by Worker and browser): continent extract of ovp.dresel.systems chosen by lat/lon first (free, no key), then private.coffee, maps.vk.com, overpass-api.de last; 15 s per mirror. An EMPTY answer from a continent extract is never taken for "OSM has nothing here" (the next mirror decides), so a wrong continent guess can never bake an empty diagram into R2. `OVERPASS_URLS` (Worker secret) still replaces the defaults. Worker pause after a failed bake 15 → 3 min; `GET …/:icao?retry=1` skips the cached 502 and the pause (once per airport per 15 s); R2 put failures are logged. Browser: failure pause 30 → 3 min, panel shows the reason and a "Retry" button (no more clearing `ss:apd:v1:cb:*` by hand). No SQL.

## CR-51 — Stale flight auto-cancel (ghost flights)
- [x] `docs/sql/0134_cr51_stale_flight_auto_cancel.sql` (manual, replayable): pg_cron `smoothsky-stale-flights` (*/15) → `cancel_stale_flights()` (server job only; `authenticated`/`anon` refused; per-flight subtransaction, company lock `SKIP LOCKED` + re-check under lock, `p_dry_run` preview). No frontend polling, no new browser RPC.
- [x] Sign of life = latest of dispatch, departure and last ACARS position (`telemetry.live.received_at`). ACARS connect/reconnect attempts do not reset it, so the 3 h clock is cumulative across all reconnect attempts; ACARS already refuses resume 20 min after the last position, so no resumable flight is cut.
- [x] Rules: `DISPATCH_TIMEOUT` (CR-01 rule, now global instead of only in the owner's session), `DISPATCH_PREFLIGHT_CAP` (never departed after 6 h even with ACARS on at the gate), `ACARS_STALE_TIMEOUT` (departed ACARS flight, 3 h without positions → CANCELLED), `CONTINUATION_STALE_TIMEOUT` (airborne ACARS continuation leg, 3 h without positions → continuation cancelled, flight back to DIVERTED at the divert airport). DIVERTED flights and continuation legs that have not taken off are never touched: aircraft on the ground, the owner decides (player may resume the next day). Keys in /admin: `stale_flight_sweep_enabled`, `stale_flight_cancel_hours` (3), `dispatch_preflight_max_hours` (6), `stale_flight_sweep_batch` (200).
- [x] Uses only the owner path `cancel_test_flight` (which runs `cancel_continuation` for continuation legs) as the owner via `act_as`, so refunds equal the manual buttons: uplift refund / airport fuel / PAX+cargo pools / mission release / relay sector / pilot lock by the existing idempotent status triggers; Spot Rental retired with deposit refund (not for continuation legs: the rental stays DIVERTED), base rental fee not refunded. Settled flights and frozen quotes untouched; reason stamped in `telemetry.auto_cancel_reason`.
- [x] Local PostgreSQL 16 with stubbed cancel paths: 13 scenarios (stale/fresh EN_ROUTE, WEB_MANUAL ignored, preflight cap, CR-01 timeout, DIVERTED rental untouched, continuation leg on the ground untouched, airborne continuation back to DIVERTED, freelancer pilot with owner absent, malformed timestamp, failure isolation, company lock skip, re-run without double refunds, dry run, caller refused). Not run against PROD function bodies.
- [x] Follow-ups: cap for a simulator left flying indefinitely (EN_ROUTE with live positions far beyond `estimated_minutes`); job-board with pilot acceptance / freelance approvals (separate topic).

## CR-53 — Dashboard MRO tag ("MRO · CHECK DUE") + picture light over the community board
- [x] Decisions (Maciek, 2026-12-11): telescopic desk arm from the board's bottom-left corner; leased + owned aircraft (Spot Rental excluded, maintained by the operator); warning window max(5 FH, 5 % of the interval) = A 5 / C 30 / D 120 FH; red for overdue, AOG and major defect; prices from one read-only RPC fetched only on click. Penalty for overdue C/D (today none) → separate CR.
- [x] `docs/sql/0137_cr53_maintenance_plan.sql` (manual, replayable; requires 0090, 0127, 0129): internal `mx_quote_at()` is the single check-pricing formula (airport size +1 with own bay, CR-48 bay discount owned 35 % / leased 15 %, CR-46 decommissioned bay ignored, Fly-in Mechanic ×2); `maintenance_quote` re-pointed to it via anchor `/*CR53:quote*/` (same JSON; CR46/CR48 markers kept, so replaying 0127/0129 is a no-op); `maintenance_plan(uuid)` (authenticated, STABLE, owner via `auth.uid()`) returns the due check, A/C/D hours left, the leg in progress and the price/availability HERE, at the NEXT stop, HQ and every active FBO (~1.3 KB). Config keys `maintenance_due_warn_hours` (5), `maintenance_due_warn_pct` (0.05). Read-only: ledger, counters, settlements and frozen quotes untouched.
- [x] Dashboard: `MaintenanceTag.tsx` (orange / red tag on a brushed-brass telescopic arm under the board's bottom-left corner, over the Fleet column; stack "1 / N" + "+N more"; popover with an aircraft switcher, price table HERE / NEXT / HQ / FBO with ✓/✗ and bay discount, "Show in Fleet" scrolls and rings the fleet card, "Ferry to <ICAO>" opens /dispatch with the cheapest base that can do the check). Below lg a plain strip above Fleet. Which aircraft are due is computed client-side (`maintenanceDue` in `lib/maintenance.ts`) from the cached ["fleet-overview"], ["economy"] and ["operational-board"] (projection + `estimated_minutes`, to count the leg in progress): showing the tag costs no request. `["maintenance-plan", id]` staleTime 10 min, only while open, no focus/reconnect refetch; marked stale on arrival (`dashboardRefreshKeys`). Fleet cards show "● C-check in 3 FH".
- [x] Community board: decorative picture light (long dark-brass hood on two C-shaped arms clipped to the top frame, pointer-events none, hidden below md) and a warm wash from the top at opacity 0.06, painted under the notes. Notes, pinLayout and fleet fit unchanged.
- [x] MaintenancePanel text: bay discount 35 % owned / 15 % leased (was a flat 35 %).
- [x] Local PostgreSQL 16 with all migrations to 0136: 39/39 (3× replay, maintenance_quote identical before/after on 7 aircraft × 4 kinds and 8 airports, discount paths, replay of 0127/0129 after 0137, plan rules C>A / D window / defect → A + mechanic / overdue / leg projection / places and roles, RENTAL and foreign aircraft refused, permissions, read-only, perform_maintenance charges the quote). `tsc --noEmit` clean, Vitest 901/901 (6 new), `vite build` OK, headless-Chrome render of the tag, popover and lamp with seeded caches.
- [x] 0137 on PROD + signed-in visual check.

## CR-54 — Overdue MRO penalty (A/C/D) + paid checks for guests at public Maintenance Bays
- [x] Decisions (Maciek, 2026-12-11): D1 GROUNDED = empty ferry only (C and D alike); D2 grace = max(10 FH, 5 % of the interval) → A 10 / C 30 / D 120 FH; D3 pro-rata lease-return reserves OFF, overdue return penalty ON (highest overdue × 1.5); D4 surcharge +25 % OVERDUE / +50 % GROUNDED, lessor return and broker deduction × 1.5; D5 bay owner share 20 % (80 % sink); D6 paid L2 upgrade 140 000 SC (public bay); D7 no guest discount (benefit = +1 airport level); D8 7-day amnesty; D9 one migration. FH are per airframe and persistent (renew / buyout keep the row); `sign_lease` always creates a new airframe (0 FH). Tiny tester group → every threshold is an `economy_config` slider.
- [x] `docs/sql/0138_cr54_mro_overdue_guest_bay.sql` (manual, replayable; requires 0137): zones OK → OVERDUE → GROUNDED per counter; `enforce_maintenance_dispatch` refuses PAX/cargo when GROUNDED (ferry, AOG/MAJOR_DEFECT rules intact); gate `mx_overdue_enforce_from` = first apply + 7 d; surcharge by the zone of the performed check's own counter (MECHANIC none); `perform_maintenance_guest(aircraft, kind, host_fob)`; host bay must be public (L2, bay installed, open, host not on vacation/decommission, host ≠ guest company); owner share via `act_as` (coop_post pattern) only when owner user ≠ guest user, hours ≥ 50 % of interval and within weekly caps (absolute 150 000 per FBO, 60 000 per player pair, rolling 7 d); table `fbo_guest_revenue` (RLS, no grants); idempotency `fleet_aircraft.mx_seq` + ledger key `mx:<aircraft>:<kind>:<seq>`; `upgrade_fob_module(base,'maintenance')`; `fbo_guest_revenue_summary`; lease return / early termination / broker buyback deductions; `maintenance_plan` extended (overdue, guest_bays).
- [x] Behaviour change: an immediately repeated check on a 0-hour counter is rejected ("just completed") and MECHANIC on a healthy aircraft is rejected — repeated A-checks no longer pump reliability.
- [x] Frontend: zone badge + surcharge in MaintenancePanel / MaintenanceTag, dispatch blocked unless ferry, `MaintenanceBayL2.tsx` on /bases (lazy guest revenue summary, staleTime 5 min, no polling), lease return / termination dialogs and OwnershipPanel show the return condition; `getBases` tolerates a missing `maintenance_level` column (level 1) until 0138 runs.
- [x] Local PostgreSQL 16 with all migrations to 0137: 106/106 (replay, quote parity during amnesty, zone boundaries, guest flow, caps, 24 crossing guest services without deadlock, 4 parallel clicks = 1 service, ledger chain intact, replay of 0127/0129/0137 then 0138). Vitest maintenance tests 16/16, tsc clean (except pre-existing test-lib typing), vite build OK. Found and fixed: cross-company posting needs `act_as`, otherwise the host's `balance_after` resets.
- [x] 0138 on PROD + visual check; replaying 0127 or 0137 requires re-running 0138.
- [x] Deferred: CR-35 registry `mx` flag semantics; C/D status on used-market listings.

## CR-55 — Airline reputation (Service Rating)
- [x] Decisions (Maciek, 2026-12-11): PAX and cargo; start 50 for every company at deployment, no backfill; D1 web/manual never raises the rating (penalties count for everyone); D2 PAX ±5% fare / ±8% demand, cargo ±3% rate / ±5% demand; D3 missions count towards the rating but get no multiplier; D4 freelancer influence ON with an Admin switch; D5 a new company of the same owner starts at min(50, lowest rating of their companies in the last 30 days); D6 no decay (vacation never penalised); D7 public Dossier shows score + band + four area bands (no component numbers); D8 supply regulator and crisis impact on traffic go to CR-56.
- [x] Calibration from PROD read-only data (60 days): landings BUTTER 59 / SMOOTH 59 / NORMAL 30 / HARD 2 → landing scores 100/80/50/10, weights 0.45/0.35/0.10/0.10; wall-clock block vs cruise estimate median ≈ +55% → scheduled block = estimate × 1.25 + 20 min, on time within +15 min, zero at block × 1.75; 21 owner cancellations after departure in 60 days (penalised from deployment); TIME_ACCELERATION_DETECTED invalidations rated 0.
- [x] `docs/sql/0139_cr55_company_reputation.sql` (manual, replayable; requires 0084/0118/0128/0138): `company_reputation` (one row per company, no FK so the owner's rating survives company deletion), append-only `company_reputation_events` (one narrow row per finished flight, PK flight_id = idempotency); deferred constraint trigger `flights_reputation` (after `flights_career_fact`, WARNING on error, never blocks settlement); BEFORE INSERT `r55_stamp_flight` freezes the MRO zone into `estimate.reputation_mx`; anchor patches `/*CR55:quote*/` (fare, ticket unit, PAX demand via `reputation_demand`, cargo saturation factor), `/*CR55:cargo*/`, `/*CR55:freighter*/`, `/*CR55:unit*/`, `/*CR55:profile*/`; 40 `reputation_*` keys with a CHECK (`reputation_config_ok`).
- [x] Frontend: Dispatch `QuoteReputationBadge` (from the quote, no extra call), Dashboard heading `CompanyReputationBadge` (one PK row, staleTime 10 min, refreshed only by `dashboardRefreshKeys` after an observed arrival), Flight Debrief reputation delta (one PK read when opened, staleTime 1 h), Dossier `PublicReputationPanel`, Admin tab "Reputation" (switches + sliders, validation mirrors SQL).
- [x] Local PostgreSQL 16 with all migrations to 0138: 45/45 (quote at rating 50 identical to pre-0139 on three routes, multipliers at 0/100, missions neutral, master switch, frozen at dispatch, idempotent apply, append-only events, HARD/late/overdue caps, sim-rate guard, web neutral, short hop, ground/airborne cancel, CR-51 stale, ACARS invalidation, abandon, admin cancel neutral, freelancer switch, daily cap, failure does not block settlement, D5, Dossier privacy, RLS, grants, config CHECK); replay of 0133/0138 then 0139 re-patches. tsc clean, vite build OK, vitest dashboard/admin rules 28/28.
- [x] 0139 on PROD + visual check; replaying 0084/0118/0128/0133/0138 requires re-running 0139.
- [x] Follow-up: review the rating distribution after ~2 weeks (sliders only, no code); CR-56 global supply wave + CR-47 crisis impact on demand; `development_level` today copies Size on ~2/3 of airports (provisional curve) and is 1 elsewhere — normalise before using it for anything.
- [x] 0140 on PROD

## CR-56 — Global demand wave + crisis impact on traffic
- [x] Decisions (Maciek, 2026-12-11; report `audits/cr56-supply-wave-2026-12-11`): the existing pool refill/burnout stays untouched; PROD data (10-seat aircraft, ~1.3 departures/day at the busiest airport, 96% average load) showed that scaling pool capacity cannot bite without emptying small airports, so the wave multiplies the **load factor** of new quotes. D1 `development_level` = 1 everywhere (backup `airports_dev_level_backup_0141`, no fuel compensation; player hubs were already 1); D2 deterministic two-sine wave, readable and plannable; D3 no "active players" term; D4 cargo/freighters at 0.6 sensitivity; D5 crisis zones per kind/tier + admin impact level per event; D6 routes across a volcanic ash core ×0.6; D7 no dispatch block, a clear warning in Dispatch; D8 Airlift zone flights, missions and relay legs are penalty-free; D9 visible in Dispatch and BREAKING; D10 radar world activity without a 60 s poll; D11 traffic-earned airport development later; D13 `radar_airport_metrics()` without arguments revoked from players.
- [x] `docs/sql/0141_cr56_network_supply_wave.sql` (manual, replayable; requires 0084/0126/0133/0139): `supply_*` / `crisis_impact_*` keys with CHECK `supply_config_bounds`; `supply_wave_at` (pure, mirrored in `src/lib/supply.ts`), `supply_terms` (wave × crisis global × min(origin, destination, ash route) for PAX, `W_cargo` for cargo), `get_supply_zones()` for the UI, admin `crisis_set_impact` / `admin_crisis_impacts`; anchor patches `/*CR56:quote*/` (before CR-55, cargo factor) and `/*CR56:dfac*/` in `flight_quote_without_fobs`; `quote.supply` frozen in the estimate. No cron, no state tables, pools and their functions unchanged.
- [x] Frontend: Dispatch `QuoteSupplyBadge` (demand index + 24 h trend from rules already loaded) and `SupplyZoneWarning`; BREAKING strip shows each event's traffic impact (`supplyZonesQuery`, staleTime 30 min, no polling); Admin tab "Demand wave" (switches, sliders, 42-day forecast computed locally, zone table editor, impact level per event); `radarWorldQuery` staleTime 10 min without interval. Radar map visuals unchanged (separate redesign thread).
- [x] Local PostgreSQL 16 with all migrations to 0140: 55/55 (3× replay, quotes identical to pre-0141 with switches off and with W = 1, wave clamps/smoothness/mean, reputation interplay, volcano at destination/ring/ramp/levels/HIDDEN/ENDED recovery, ash route, earthquake rules, global cap, Airlift and mission exemption, frozen at dispatch, grants, D13 revoke, config CHECK); vitest supply + admin rules 27/27; tsc clean, vite build OK.
- [x] 0141 on PROD (verified 2026-12-11: anchors, dev level 0/12648 backup, grants, wave, volcano ramp).
- [ ] Frontend on main + visual check; review the wave strength (sliders) after ~2 weeks.



## CR-57 — Radar: readable map (tiles) + egress without polling
- [x] Hotfix (main, 2026-12-11): `radar.tsx` no longer overrides `radarWorldQuery` with a 60 s interval (CR-56 D10 now applies); `radarContextQuery` 10 min staleTime, no interval (it polled 3 queries per 200 airports every minute, even while idle).
- [x] PROD pg_stat_statements (report `audits/cr57-radar-2026-12-11`): no-arg `radar_airport_metrics()` ~19.6k calls / ~23 000 s total (revoked in 0141, D13), `radar_airport_metrics(p_icaos)` 24.8k calls; world activity = 47 ports; tiers T1 16 794 … T7 284; 31 717 pools; 3 FBO airports.
- [x] `docs/sql/0142_cr57_radar_map_cells.sql` (manual, replayable, read-only for players): `radar_airport_snapshot` (ops 7d, parked, PAX %, public FBO count) rebuilt at most every `radar_snapshot_minutes` (15) by the first caller (try-lock, 0135 pattern); `radar_map_cell(band, x, y, tiers)` — band 0 world (top 400: active, then T6–T7), band 1 15° cells (≤ 250), band 2 5° cells (≤ 600), biggest/most active first; index `airports(lat, lon)`.
- [x] Frontend: `radar-cells.ts` (`radarCells`, `radarCellQuery` 15 min, no polling; `placeLabels` collision, max 40 labels), `RadarMap.tsx` (all airports as dots on one canvas; square tiles/chips for important airports, rebuilt once per pan/zoom; no pulse rings/gauges/popups; crisis zones from `supplyZonesQuery`; flight markers moved every 5 s instead of rebuilt every 1 s; callsigns for own/focused/zoom ≥ 7), `RadarAirportCard.tsx` floating card, `radar.tsx` (no world/tier/context-of-everything/FBO-registry queries; one-airport details on click; 1 s clock only with a flight panel or the board open).
- [x] Tests: `radar-cells-sql.test.ts` (PGlite, 0142 twice: snapshot values, auth, bands/limits/order, TTL), `radar-cells.test.ts`, `radar-world.test.ts`; full vitest 920/920 (one pre-existing empty suite), `tsc --noEmit` clean, local screenshot.
- [x] 0142 on PROD, then frontend push; check pg_stat_statements after a day (reset first).

## CR-58 — Pilot Applications & Approval (recruitment by application)
- [x] Decisions (Maciek, 2026-12-12): one `hiring_mode` for Roster and Freelance — `closed` / `approval` (default) / `open`; pilots apply from /profile for either form with a short message and see Pending → Accepted / Rejected (+ owner reply) there; owner accepts with the candidate's career card (hours, % Butter/Smooth, Hard landings, recent flights); owner sees the airline's pilots and can dismiss (optional block on new applications, liftable); freelancers active in the last 30 days keep access at deployment (PROD: 0).
- [x] `docs/sql/0143_cr58_pilot_applications.sql` (manual, replayable; requires 0105, 0128): `companies.hiring_mode` (+ `is_hiring` kept in sync by trigger, old `set_company_hiring` still works), `companies.recruit_pending`, `profiles.recruit_unseen`; server-only tables `pilot_applications`, `pilot_freelance_access`, `pilot_company_bans`, `pilot_membership_events`; RPCs `apply_to_airline` (max 3 pending, 7-day cooldown after rejection, 14-day lazy expiry, open = instant Roster), `withdraw_application`, `decide_application` (pilot lock → airline → application; stale candidate = WITHDRAWN), `company_applications` (keyset 20), `applicant_career_card` (keyset 20, own candidates/pilots only, no money), `company_pilots`, `dismiss_pilot`, `lift_pilot_ban`, `leave_freelance`, `mark_recruitment_seen`, `set_company_recruitment`; `pilot_mode_for` FREELANCE only with access or `open` and never when blocked; `join_roster` = Roster application; `hiring_companies` + mode and my status; `my_pilot_profile` + applications / freelance / dismissals.
- [x] Egress / CPU: `pilot_operations` scans only fleets of airlines the pilot can fly (was: the whole world fleet + 2× `pilot_mode_for` per aircraft, also for owners on /profile) and calls `leaderboard_totals()` once instead of once per stake (PROD: 521 calls, 124 ms mean); indexes `fleet_aircraft(company_id)` active, `pilot_ledger(user_id, id DESC)`; /profile `pilot-ops` and `stake-market` get 5 min staleTime. Dots come from columns already loaded (`ensure_my_profile`, `companyQuery`): no new polling.
- [x] Frontend: `recruitment.ts` (+ test), `PilotApplicationsPanel.tsx` (owner: applications, career card dialog, pilots, dismiss/block), `profile.tsx` (mode selector, pilot contracts & applications, Apply form), `AppShell.tsx` (dot), `pilot.functions.ts`, `recruitment-rules.ts`, `types.ts`, `guide.tsx`.
- [x] Local PostgreSQL 16 (all migrations to 0142): 103/103 (mode mapping, grandfathering, apply limits/cooldown/expiry, decide/race of two airlines, dismissal mid-flight keeps frozen terms, ban survives `open`, privacy of career card, table/function grants, stake values identical, 0105 ↔ 0143 replays); `tsc --noEmit` clean, `vite build` OK, vitest recruitment 8/8.
- [ ] 0143 on PROD, then frontend push; check `pilot_operations` in pg_stat_statements after a day (reset first).
- [ ] Follow-up (not in CR-58): `companyQuery` still selects `*` with `airports(*)` on every screen.

## CR-59 — Discord event feed (#world-ops, #airline-news)
- [x] Decisions (Maciek, 2026-12-12; report `audits/cr59-discord-feed-2026-12-12`): D1 two channels (`world`, `airlines`; `logbook` reserved, silent without a Vault secret), D2 MVP = crisis, Airlift, airline debut, satellite FBO / HQ move, hiring, landing records, 12 h digest; D3 records per aircraft type and all-time (ACARS, BUTTER/SMOOTH, ≥ 20 NM); D4 digest 09Z / 21Z; D5 callsign + airline + aircraft + route, player opt-out; D6 English; D7 send every 5 min; D8 max 3 posts per company per UTC day; D9 hiring hook on CR-58 `hiring_mode` closed → approval/open.
- [x] `docs/sql/0144_cr59_discord_feed.sql` (manual, replayable; requires 0126/0128/0129/0133/0143, pg_net, pg_cron, supabase_vault): server-only `discord_feed_outbox` + `discord_feed_config` (not in `economy_config`); AFTER triggers on `flight_career_facts`, `world_events`, `crisis_airlifts`, `company_fobs`, `companies` (one-row INSERT, WARNING on error, never block settlement; no anchor patches); cron `smoothsky-discord-feed` (*/5) renders at send time (opt-out, flight/event/hiring re-verified, 30 min flight delay), batches ≤ 10 embeds × 2 messages per channel, `allowed_mentions: []`, Discord-markdown escaping, webhook URL only from Vault (`discord_feed_webhook_<channel>`), 429/5xx retry, 4xx FAILED; cron `smoothsky-discord-digest` (0 9,21). Admin `discord_feed_preview()`, server `discord_feed_test(channel)`.
- [x] Frontend: /profile "Discord feed" switch (`set_discord_feed_opt_out`, value from the existing `ensure_my_profile` row, no new query), one sentence in Pilot's Guide (Leagues chapter), `types.ts`. No polling, no new reads on any screen.
- [x] Local PostgreSQL 16 (all migrations to 0143, pg_net/Vault doubles): 86/86 (3× replay + replay with data, grants/RLS, escaping, debut/record rules incl. backfill guard and owner cooldown, `flight_career_upsert` path, failing outbox does not block a fact, batching/limits, 2xx/429/404/no-response, non-Discord URL refused, re-verification, opt-out at send, cap, FBO/HQ/hiring incl. legacy `is_hiring`, crisis/airlift milestones, digest, switches, preview); replay of 0126/0128/0129/0133/0143 after 0144 keeps the 7 triggers. `tsc --noEmit` clean, `vite build` OK.
- [x] Discord channels (read-only for @everyone) + Vault secrets `discord_feed_webhook_world` / `discord_feed_webhook_airlines` on PROD.
- [x] 0144 on PROD + `discord_feed_test` on both channels, frontend pushed (2026-12-12, Maciek: webhooks and /profile switch work).
- [x] CR-59b `docs/sql/0145_cr59b_discord_flights_logbook.sql` (manual, replayable; requires 0144): `#flights-logbook` (Vault `discord_feed_webhook_logbook`) — one post per settled flight (callsign/airline, aircraft, route, NM, block time, arrival, touchdown fpm + grade; HARD without fpm by `flight_hide_hard_landing`), 30 min delay + re-verification, outside the D8 cap; render shared with 0144 (0144 in repo carries the FLIGHT branch, so replay order does not matter). Local: 101/101 incl. PROD order 0144 → 0145 ×3 → 0144 replay.
- [ ] 0145 on PROD (webhook test passed 2026-12-12, but `FLIGHT` hook not installed yet: FJO300C had no logbook entry) + one-time enqueue of FJO300C.
- [x] CR-59c `docs/sql/0148_cr59c_feed_pirep_review.sql` (manual, replayable; requires 0144/0145/0146): `discord_feed_flight_ok` accepts `review.state = OVERRIDDEN` (Override & Settle keeps `cancellation_reason`; NLR162 would have been dropped), same definition in 0144; AFTER UPDATE OF state on `pirep_reviews` → DISMISSED / OVERRIDDEN revive FLIGHT_INVALID entries of that flight (< 24 h): logbook + debut, record only if still best on type; CLAWED_BACK / CONFIRMED stay out. Local: 13/13 (real admin DISMISS, record beaten, clawback, 24 h, override) + CR-59 suite 101/101.
- [ ] 0148 on PROD; after 2 weeks review volume (step 2: FLEET_DELIVERY).

## CR-60 — Optimistic PIREP settlement + PIREP audit in Admin
- [x] Trigger (2026-12-12): NLR162 (CCZ2 → CYHO, resumed after `gps_reconnect_at`) cancelled at PIREP for `IMPLAUSIBLE_LOW_FUEL_BURN`; the gateway answered HTTP 200 with `{ok:false,status:'CANCELLED'}` and ACARS 1.3.1 logged `[PIREP OK] Flight settled`.
- [x] `docs/sql/0146_cr60_pirep_optimistic_settlement.sql` (manual, replayable; requires 0145; md5 guard on the live `acars_pirep`): low burn settles as COMPLETED with a soft flag (`LOW_FUEL_BURN` / `LOW_FUEL_BURN_AFTER_RESUME`) + `telemetry.tracking_evidence`; hard cancel only with GPS speed / jump evidence, in-flight refuel, tracked GPS < 50% of the route, or ≥ `pirep_soft_flag_limit` (3) open low-burn flags of the pilot in `pirep_soft_flag_window_days` (7). Burn evidence includes the tank delta since the departure fuel check. PIREP replies carry `status`, `cancellation_reason`, `review_flags` (codes only), `message`.
- [x] `pirep_reviews` queue (deferred status trigger on ACARS flights, 60-day backfill) + `admin_pirep_review_list` (keyset, 30 rows) + `admin_pirep_review_action` (DISMISS / CLAWBACK / OVERRIDE / CONFIRM; admin-only, idempotent, new ledger entries only: `FLIGHT_CLAWBACK`, `flight:<id>:OVERRIDE:<kind>`). Reputation is not recalculated; Discord keeps skipping flagged / ACARS-cancelled flights.
- [x] Frontend: Admin tab **PIREPs** (`AdminPirepReview.tsx`, `pirep-review.ts`; mounted only when open, staleTime 60 s, no polling), Dispatch board shows the ACARS cancellation reason (`cancellation_reason:telemetry->>cancellation_reason`, one short text field).
- [x] ACARS 1.3.2: `[PIREP REJECTED] Flight cancelled: <reason>` / `[PIREP OK] Flight settled (flagged for routine review)`; works against the pre-0146 response too.
- [x] Local PostgreSQL 16 (migrations to 0145): 73/73 (incl. CRLF body as on PROD); `tsc --noEmit`, `vite build`, vitest (projections, ACARS tracking); ACARS `py_compile` + `t_pirep_132.py` + 1.3.1 `t_logic.py`.
- [ ] 0146 on PROD (after Q1 md5 check), frontend push, ACARS 1.3.2 release; Override & Settle for NLR162 in Admin → PIREPs.

## CR-61 — Boeing 737-200 Advanced (gravel kit) + 737-200C Combi
- [x] Request (2026-12-12): FlyJSim 732 (X-Plane), northern gravel jet. Decisions (Maciek; report `audits/cr61-b732-gravel-kit-2026-12-12`): D1 T5; D2 remote strip fallback only T1–T3; D3 combi = separate type `B732C`; D4 24 500 SC/week, 6 370 000 SC, deposit 49 000 (B732C ×1.05); D5 not in Bush Master; D6 gravel wear; D7 belly 4 500 kg.
- [x] Finding: `runway_is_unpaved()` only fires for Size < 3 and < 3 500 ft, so any T4+ jet could Ad-hoc land on a long gravel strip (Route Board already blocked it). The gravel kit had no niche until this was closed.
- [x] `docs/sql/0150_cr61_b732_gravel_kit.sql` (manual, replayable; requires 0141; anchors `/*CR61:runway*/`, `/*CR61:wear*/`, `/*CR61:bush*/`): `runway_class_for(icao, min_ft)` (paved ≥ min / gravel ≥ min × 1.1, overrides win, same as `route_board_runway_ok`); T4+ (`gravel_kit_min_tier` 4) without `unpaved_capable` cannot land on gravel; with the kit gravel must be ≥ min × 1.1; gravel wear = A-check of the tier × `gravel_wear_pct_of_a_check` (0.025) per gravel take-off or landing (B732: 450 SC), frozen in `maintenance` + `gravel_wear` / `gravel_cycles` / `runway_gravel`; fallback capped by `unpaved_fallback_max_tier` (3); Bush Master facts only for tier ≤ `bush_league_max_tier` (4), new flights only. Catalogue rows B732 / B732C (`ON CONFLICT DO NOTHING`).
- [x] Frontend: Market badge GRAVEL KIT (`unpaved_capable && tier ≥ 4`, existing cached catalogue, no new query), Dispatch `[GRAVEL]` note and "Maintenance reserve (incl. gravel wear …)", Admin validation of the four keys.
- [x] Local PostgreSQL 16 (migrations to 0149 + PROD definitions from Q6): 32/32 (incl. frozen pre-migration quote, settlement from frozen maintenance, replay, override, gravel→gravel 2 cycles, departure from gravel without kit).
- [x] 0150 on PROD (2026-12-12): Q7 = 0 affected T4+ flights; verification cr61_runway/wear/bush = true, 4 config keys, B732 + B732C in the catalogue.
- [ ] Frontend push (market badge, Dispatch [GRAVEL], Admin keys); economy pass for T5–T7 after first jet flights.

## CR-62 — Mission fit checks the runway (Community Board, /missions, accept, Local Ops)
- [x] Trigger (2026-12-12): Community Board pinned "Blood bank resupply EGPG → EGQL · 35 NM from LN-VAF", but LN-VAF could not even reposition there (Ad-hoc EGPK → EGPG: "Destination runway is too short"). Board fit was load-only (`lib/missions.ts` deliberately skipped runways), `near_nm` was the nearest aircraft of any type, `accept_special_mission` checked neither runway, and the Local Ops spawner only checked the template's `min_rwy_ft`.
- [x] Decisions (Maciek): D1 the server decides (one SQL rule, no TS copy) · D2 offers nothing in the fleet can fly are not pinned · D3 accept checks both runways and range · D4 T1–T3 remote-strip fallback optimistic on the board (the quote still checks it) · D5 Local Ops picks fields the hotspot pilot's aircraft can use · D6 runway overrides in the T1–T3 quote: separate, later.
- [x] `docs/sql/0151_cr62_mission_runway_fit.sql` (manual, replayable; requires 0132, 0089, 0128, 0150; anchors `/*CR62:board*/`, `/*CR62:accept*/`, `/*CR62:spawn*/`): `mission_runway_ok(type, icao, landing)` mirrors `flight_quote_without_fobs` after 0150 (length ≥ min; landing adds the CR-61 gravel rules and the T4+ unpaved block); `mission_type_block` = first failing stage LOAD → RANGE → RUNWAY_DEST (cargo with All-Cargo bonus, freighters catalogue, charters seats + hold). `get_mission_board`: `near_nm` / `near_registration` = nearest airline aircraft that can really fly the job (pickup runway: take-off if parked there, landing if it must reposition), new `fit_block` when none can; flyable offers sorted before unflyable ones within the 80-row limit; one evaluation per (mission × fleet type). `accept_special_mission` rejects with the concrete reason. `local_ops_spawn` filters pickup and destination by `flight_career_facts.aircraft_type_id` of the hotspot landing (new missions only).
- [x] Frontend: Community Board hides unflyable offers and shows real NM for the nearest fitting aircraft (no more "ELSEWHERE" guess); /missions keeps the full market list but shows the reason ("Runway at EGPG too short for your fleet") and disables Accept; "Ready at my airports" skips them. Same cached `["missions"]` query (staleTime 10 min, no polling); payload +1 short field per row.
- [x] Local PostgreSQL 16 (0132/0089/0150 definitions + 0151, replay): 36/36 board/accept + Local Ops spawn check (DH8D hotspot: 40/40 missions flyable; legacy/no type unchanged); ~90 ms for 150 offers × 25 aircraft. `tsc --noEmit`, vitest (missions + preview 25/25), `vite build` OK.
- [ ] 0151 on PROD (after Q1 anchor/rollback dump), then frontend push. D6 (runway overrides in the T1–T3 quote) later.

## CR-63 — Pausing a flight in ACARS (pause, "Pause flight" button, TOD hold)
- [x] Trigger (2026-12-12): a tester paused X-Plane 12 for dinner (~1 h, CRUISE). ACARS 1.3.0 dropped the flight after 2 min ("values have not changed … paused, frozen or crashed"); he unpaused and landed, not knowing the 20 min resume window had expired. OBJECTOB stayed EN_ROUTE until the CR-51 sweep. Report `audits/acars-pause-2026-12-12/RAPORT_pauza_ACARS.md`.
- [x] Decisions (Maciek): D1 hybrid: "Pause flight" button (pauses the sim) + automatic detection as the safety net (sim pause flag; aircraft frozen while the sim answers = MSFS Active Pause); D2 90 min per flight, all pauses together; D3 limit used up → interrupted + the last 20 min to resume, no cancel; D4 a pause counts as a delay (punctuality on the wall clock, unchanged), D4b anti-cheat uses flight time without pauses; D5 soft flag for a position jump, fuel at pause shown, no cancel on unpause (reports on hold until the fuel fits); D6 "ACARS · PAUSED" on the web; D7 TOD hold for long-haul (≥ 5 h, ≤ 300 nm from the destination, CRUISE/DESCENT above FL100, once per flight, up to 12 h, not a delay).
- [x] Stage 1 — ACARS 1.3.3 (client only, no SQL): pause = state PAUSED instead of a disconnect; the same position + fuel at pause reported every 60 s (fewer writes than CRUISE); countdown on the button (90:00, red < 10 min, chime at 10 / 2 min); X-Plane `sim/time/paused` + pause commands (Web API v2, UDP CMND fallback), MSFS PAUSE_ON/OFF; TOD hold (client rules); fuel hold after unpausing (+2 gal = the server's in-flight limit); PIREP `flight_time_hours` without pauses; interrupted banner with the resume countdown and a red "NOT TRACKED" banner when it expires; pause time survives a crash (`flight_session.json`). Tests: `t_pause_133.py`, `t_xpcmd_133.py`, CR-60 PIREP test, GUI screenshots (Xvfb).
- [x] ACARS 1.3.3 tested by Maciek on MSFS 2024 (2026-12-13: pause/resume in ACARS, in-game pause detected, Active Pause ignored, restart mid-pause keeps the budget). Rule: pause and resume in the same place (ACARS or the simulator); a cross combination is not guaranteed, ACARS tells the pilot where to unpause. X-Plane 12: waiting for the tester.
- [x] Stage 2 (delivered as files, awaiting manual run) — `docs/sql/0152_cr63_acars_pause.sql`: `acars_position` accepts `paused` / `pause_kind` ("PAUSE" | "TOD"); time between consecutive paused reports (gap capped at 120 s) is counted in `telemetry.pause_used_sec` (budget `acars_pause_budget_min` = 90) or `telemetry.tod_hold_used_sec` (`acars_tod_hold_max_hours` = 12, only when route length / cruise ≥ `acars_tod_min_block_hours` = 4.5); over budget (+ `acars_pause_slack_sec` 300) the paused report is rejected with P0409, the flight keeps the normal 20 min window; speed windows restart around a pause; `PAUSE_POSITION_JUMP` soft flag; fuel added after a pause up to `acars_pause_fuel_tolerance_gal` (12) per flight, above → `ILLEGAL_REFUEL_IN_FLIGHT` (context PAUSE). Gateway zod (`paused`, `pause_kind`), label "ACARS · PAUSED" / "ACARS · TOD HOLD" (`acars-status.ts`), Pilot's Guide block "Pausing a flight" (with the red "same place" warning), ACARS 1.4.0 (+12 gal, `pause_kind`). Frozen quotes, settled flights and PIREP untouched.
- [ ] Stage 2 deploy: run 0152 in Supabase, push the three TS files, release ACARS 1.4.0 (the server accepts 1.3.3 `paused` too; its TOD hold is then counted as an ordinary pause until 1.4.0).
- [x] CR-63b (`docs/sql/0153_cr63b_punctuality_radar_pause.sql`): punctuality (CR-55 `reputation_apply`) no longer counts the long-haul TOD hold (`telemetry.tod_hold_used_sec`), an ordinary pause stays a delay; radar shows "ACARS · PAUSED" / "ACARS · TOD HOLD" via `get_live_radar_paused()` (ids only, piggybacks on the radar's 60 s cadence, stops when the radar is idle).
- [ ] Not doing (decision Maciek 2026-12-13): lower bound of `flight_time_hours` in the PIREP (impact limited to one of five reputation components).

## CR-64 — League seasons & trophies (extension of CR-41 / CR-41b)
- [x] Decisions (Maciek 2026-12-13): calendar-quarter seasons (`league_season_months` 3 = quarter, 1 = month, from the next season on); one endless **Beta Season** until Live, closed by hand in /admin → Seasons on the Live day (TOP-3 of every league get the Beta Season trophy, every pilot with ≥ 5 ACARS flights in the beta gets a permanent **Beta Pilot** badge); first Live season runs to the end of the current period, or of the next one when fewer than 45 days remain; cosmetic rewards only (no SC, `company_ledger` untouched); admin can void exploits before the season is finalised. "Pilot of the month" → CR-64b, not in this CR.
- [x] `docs/sql/0154_cr64_league_seasons.sql` (manual, replayable; requires 0118, 0128, 0117 `coop_cargo_legs`, `company_ledger`, `is_admin()`; anchor `/*CR64:trophies*/` on `get_public_company_profile`): `league_seasons` (OPEN → CLOSING at `ends_at` → CLOSED after `league_season_finalize_hours` 48), `league_season_ranks` / `league_season_grid` (the same 11 leagues and rules as 0118, from the slim `specialization_flight_facts` in the season window — no JSONB, no flights scan), `league_trophies` (name/ICAO snapshot, UPDATE/DELETE blocked except the revoke flag), `user_badges` (`BETA_PILOT`), `league_fact_voids`, `league_season_exclusions`. pg_cron `smoothsky-league-season` hourly (`league_season_tick`: closes, opens the next season, finalises after the hold, idempotent, catches up after downtime).
- [x] Season-only anti-farming (all-time unchanged): ≤ `league_season_pair_daily_cap` (2) flights per company / airport pair (both directions) / UTC day count in the counter and sum leagues; Butter Boss needs `league_season_butter_min_landings` (20; tier grid keeps 5); a medal needs `league_season_trophy_min_flights` (5) flights in the league; ties share the medal. Test invariant: Beta with the limits off == the all-time ranking (10 leagues exactly, Butter at an equal minimum).
- [x] Exploit handling: CR-60 CLAWBACK voids the flight in the leagues automatically (trigger on `company_ledger`, can never fail the ledger insert); admin RPCs (`is_admin()`, reason required): void / restore a flight (sets `specialization_flight_facts.is_acars` false and remembers the old value — the flight leaves the season AND all-time rankings), exclude a company from one league or all leagues of a season, revoke a trophy (flag only), finalise early, close the Beta Season (typed confirmation).
- [x] Zero new egress: `get_specialization_leaderboard(p_league, p_scope DEFAULT 'season')` — same request, same 15-min snapshot rhythm, season name, days left (computed in the browser, no timer) and own rank included; `p_scope='alltime'` = the 0118 payload; Dossier gets `season_trophies` (≤ 50) + `beta_pilot` in the existing profile request. Admin tab mounted on open, staleTime 60 s, no polling.
- [x] Frontend: `specialization-leagues.ts`, `leaderboard.functions.ts`, `SpecializationLeagues.tsx` (Season | All-time switch), `CompanyDossier.tsx` (trophies, Beta Pilot), `league-seasons.ts` + `AdminLeagueSeasons.tsx` + `admin.tsx` (tab Seasons), `guide.tsx`. The frontend also works before 0154 is run (it then shows the all-time ranking).
- [x] Local PostgreSQL 16 (all migrations to 0153 + PROD definitions): `tests_local_cr64/t64.py` 72/72 (3× replay, Beta == all-time, pair cap, Butter/medal minimums, exclusions, void/clawback, period maths and the first-Live rule, close Beta, finalisation idempotence, trophy guard, tick catch-up, permissions); `tsc --noEmit` clean; `league-seasons.test.ts` 7/7.
- [ ] 0154 on PROD (before the frontend), push the files, check `SELECT * FROM league_seasons` (BETA / OPEN) and the cron job.
- [ ] On the Live day: /admin → Seasons → "Close Beta Season". Review the TOP-5 per league first (with 1–4 companies per league on PROD a medal needs ≥ 5 flights in that league).
- [ ] CR-64b (later): "Pilot of the month" (ranking of pilots from `flight_career_facts`, no reset), season history page, Discord "season closed" post (CR-59).

## CR-65 — Airport development (traffic-earned levels) + Airport Special Ops
- [x] Decisions (Maciek 2026-12-13; report `audits/cr65-airport-development-2026-12-13`): v1 (level as a demand multiplier) rejected — it fights the 95 % pool ceiling, the hourly refill and the CR-56 wave. v2: the level is a **shared construction goal** and never touches demand. D1 decay behind an admin switch, OFF; D2 one owner fills ≤ 20 % of a bar per airport per UTC day; D3 web/manual flights × 0.5; D4 everyone starts at L1 (from zero); D5 fuel farm grows with the level; D6 Special Ops: 15 % daily chance per eligible airport, ≤ 3 new per day world-wide, 7-day board life; D7 no limit per cargo type.
- [x] Bar: Σ (PAX moved / PAX pool + cargo kg moved / cargo pool) over arrivals and departures; target for L→L+1 = 100 % × (1 + 0.25 × (L−1)) × `airport_dev_target_mult`, frozen when the airport enters the level. Rewards: Airport Special Ops from L2, public Maintenance Bay L2 upgrade from L3 (existing L2 bays kept), larger fuel farm (`development_level` drives `airport_fuel_capacity`). The hard-coded +10 % pool bonus per `development_level` is removed from the six pool functions.
- [x] `docs/sql/0155_cr65_airport_development.sql` (manual, replayable; requires 0117, 0128, 0138, 0142, 0151, 0154, `is_admin()`): 24 `airport_dev_*` keys with CHECK `airport_dev_config_bounds`; `airport_dev_state` / `airport_dev_facts` (one row per flight × airport, voidable) / `airport_dev_events` / `airport_special_ops` / `airport_dev_tick_state`; deferred trigger `flights_airport_dev`; CLAWBACK trigger voids facts; pg_cron `smoothsky-airport-dev` 03:15 UTC (`airport_dev_tick`: level-ups, decay if on, close + spawn ops, once per UTC day). Special Ops reuse CR-32 relay contracts (`coop_cargo_contracts.special_ops_id`), so settlement, escrow and ACARS-only stay one path. Anchors `/*CR65:pool*/`, `/*CR65:bay*/`, `/*CR65:count*/`; `get_coop_board` gains `special_ops_level`, `radar_map_cell` gains `dev_level`, `dev_pct`, `ops`.
- [x] Egress: the radar tile already carries level and bar (no new request); `special_ops_map()` ≤ 60 rows, staleTime 15 min, only while the Special Ops layer is on; `special_ops_detail(id)` on click (5 min); `airport_development_card(icao)` in the airport card (6 h). Admin tab keyset 20/page, staleTime 60 s. No polling anywhere.
- [x] Frontend: `airport-development.ts`, `SpecialOpsCard.tsx`, `RadarMap.tsx` (pulsing beacon at the origin, ring at the destination, dotted great-circle line, layer switch), `radar.tsx`, `RadarAirportCard.tsx`, `RadarDetails.tsx`, `radar-cells.ts`, `RelayBoard.tsx` + `coop.ts` (◉ Special Ops badge), `missions.tsx` (`tab=RELAY`), `admin-rules.ts` + `AdminAirportDevelopment.tsx` + `admin.tsx` (tab Airport development), `guide.tsx`, `styles.css`.
- [x] Local PostgreSQL 16: `t65.py` 86/86 (3 fresh runs, 2× replay; pools, fuel and `radar_airport_metrics` identical to pre-0155 at L1); `tsc --noEmit` clean; `vite build` OK; `airport-development.test.ts` 7/7.
- [ ] 0155 on PROD (with `airport_dev_enabled` false), push the files, then switch it on in /admin → Airport development.
- [ ] Calibration after ~2 weeks: at today's traffic the busiest airports need months for L2 while small fields need days — tune `airport_dev_target_mult` and the Special Ops chance from /admin.

## CR-66 — Re-registration at lease buyout
- [x] Finding (2026-12-14): buyout (`manage_lease` 'buyout', CR-24) kept the automatically assigned lease registration; there was no way to choose one. `company_ledger.reference` stores the registration of the time (deposit, weekly payments, buyout, MRO, insurance), and `aircraft_finance`, `transaction_history_page` and the Finances report attribute those entries by registration — a plain `UPDATE registration` would silently drop the airframe's lease history from its P&L and let a reused registration pick it up.
- [x] `docs/sql/0156_cr66_buyout_reregistration.sql` (manual, replayable, one transaction; requires 0101, 0113, 0135; anchors `/*CR66:ledger_ref*/` on `aircraft_finance`, `/*CR66:former_reg*/` on `transaction_history_page` (+ optional legacy `transaction_history`), `/*CR66:requested*/` / `/*CR66:random*/` on `aircraft_registration`): `fleet_registration_history` (append-only, owner RLS SELECT, global unique normalized registration — a former registration is reserved forever); trigger `cr66_registration_guard` (no INSERT/UPDATE to a former registration; `registration` UPDATE only inside `lease_buyout_registered`); `lease_buyout_registered(p_aircraft, p_registration)` = format check against the HQ country rule (`registration_rule_check`, server-only) → existing `manage_lease(..,'buyout')` (same quote, same `AIRCRAFT_PURCHASE`, same idempotency key) → collision check under advisory lock 814503 (fleet, history, ACTIVE used listings) → rename. Free, once per airframe (buyout happens once), no new ledger entry; any error rolls back the buyout too.
- [x] Frontend: buyout confirmation in `AircraftDetails.tsx` has an optional "New registration" field (rule from the cached catalogue + cached company, no new request on open); `buyoutLease` in `fleet.functions.ts` (without a registration it still calls `manage_lease`, so it works before 0156); Finances report maps former registrations (`fleet_registration_history`, slim projection, empty before 0156); `registrationRulesQuery` cached 24 h (was refetched on every mount).
- [x] Local PostgreSQL 16 (all migrations to 0155): `t66.py` 31/31 (rollback on bad format / taken / listed registration, foreign and anonymous callers, exact charge, history attribution in `aircraft_finance` and `transaction_history_page`, double buyout, reserved former registration on insert / purchase / buyout, direct UPDATE blocked, RLS, plain and same-registration buyout, legacy `manage_lease` path), replay ×2; `tsc --noEmit` clean; vitest registration + finances green.
- [ ] 0156 on PROD (before the frontend), push the files.
- [ ] Later (optional): show "ex-<registration>" in the airframe logbook; admin-set re-registration fee (would need a new ledger entry type).

## CR-67 — Domain smoothsky.net, e-mail and closed-beta gate
- [x] Decisions (Maciek, 2026-12-14): one domain, `smoothsky.net` (no `.app`); `workers.dev` stays online for good as the API alias (installed ACARS clients keep their saved host); Google sign-in hidden during the closed beta; beta members are hand-picked by the admin (no public waitlist form).
- [x] Worker: `wrangler.jsonc` Custom Domains `smoothsky.net` + `www`, `workers_dev: true`; `src/server.ts` 301 from the old host and `www` to the canonical host for GET/HEAD only and never for `/api/` (urllib turns a redirected POST into a GET / fails on 307-308); canonical + `og:url` on `/`, `robots.txt` (+ `Sitemap`), `sitemap.xml`. ACARS 1.4.1: default URLs on smoothsky.net, saved `workers.dev` hosts migrated, one session-only fallback to the old host at connect when the new one is unreachable.
- [x] Supabase Auth: Site URL `https://smoothsky.net`, Redirect URLs, custom SMTP via Resend (`smoothsky@smoothsky.net`, SPF/DKIM in Cloudflare DNS).
- [x] Finding: "Forgot your password?" confirms an unconfirmed e-mail, so a template without a link is NOT a gate. `docs/sql/0157_cr67a_beta_gate.sql` (manual, replayable): `beta_access` (e-mail, PENDING/APPROVED/REJECTED), `beta_settings.open_signups`, Auth hook `hook_before_user_created` (only approved e-mails can be CREATED, also via OAuth/invite; existing accounts untouched; instant rollback = disable the hook). Existing e-mails seeded as APPROVED. Verified on PROD both ways (unapproved alias rejected, approved alias registered).
- [x] `docs/sql/0158_cr67b_beta_admin.sql` (manual, replayable; requires 0157 and `is_admin()`): `admin_beta_list` (keyset on created_at, email; counters), `admin_beta_decide` (atomic upsert, `decided_by = auth.uid()`), `admin_beta_mark_invited`; all start with `is_admin()`; no policies on the tables.
- [x] Frontend: Admin → "Beta access" (`AdminBetaAccess.tsx`, `beta-access.functions.ts`, `beta-access.ts`, `beta-mail.server.ts`): add an address, "Approve & send invite" (Resend, server side, secret `RESEND_API_KEY` on the Worker), Resend invite, Revoke; mounted on open, 50-row keyset pages, staleTime 60 s, no polling. The approval stands even if the e-mail fails.
- [x] Local PostgreSQL 16: `t67b.py` (0157 + 0158 ×3 replay, permissions, keyset, hook allow/deny); `tsc --noEmit` clean; `beta-mail.test.ts`.
- [x] 0158 on PROD (before the frontend), set Worker secret `RESEND_API_KEY` (Resend key with "Sending access"), push the files.
- [x] Restore the link in the Supabase "Confirm sign up" template (done by Maciek) — the gate is now the hook, not the template.
- [ ] Search Console property `smoothsky.net` + sitemap; `UPDATE discord_feed_config SET value='"https://smoothsky.net"' WHERE key='site_url'`.
- [x] Public "Request access" form (Turnstile + per-IP limit) -> done in CR-90 (the decision "no public waitlist form" above is replaced by CR-90).
- [ ] Later (optional): public `/docs` for SEO (`og:image` done in CR-130), native Supabase Google provider behind the same hook.

## CR-71 — Mission category pills (tier classes for special missions)
- [x] Decisions (Maciek, 2026-12-14, player feedback point 3; report `audits/player-feedback-2026-12-14/pkt3-pigulki`): pills "General Aviation - T1-T3", "Bizjet - T4", "Regional - T5", "Medium Range - T6", "Long Haul - T7", "Cargo - T2-T3", "Cargo - T4-T5", "Cargo - T6-T7"; visibility by the tiers of the player's airline fleet; MEDEVAC/AOG/RELIEF = Cargo family; Local Ops stay small; Relay/Airlift/Special Ops without pills; 6 open per pill, a pill spawns only while some airline fleet has an aircraft of its tiers (T6/T7 switch on by themselves).
- [x] `docs/sql/0163_cr71_mission_category_pills.sql` (manual, replayable, one transaction; requires 0132, 0151): `special_missions.aircraft_class` + CHECK; 10 `mission_class_*` economy_config keys (targets, distance bands, min airport size, expiry, payout multiplier, T1 share); `mission_class_for` (lowest catalogue tier that can fly it), BEFORE INSERT trigger for Local Ops / crisis; `refresh_class_missions` (reference aircraft = a real type from active fleets in the pill range, load and range from the catalogue, existing payout formulas); anchors `/*CR71:gen*/` (refresh_special_missions), `/*CR71:board*/` (get_mission_board filter + `aircraft_class` + fit_block TIER), `/*CR71:accept*/`, `/*CR71:quote*/` (flight_quote_cargo); backfill of OPEN missions.
- [x] Frontend: `MissionClassPill.tsx`, pill on /missions rows, accepted and completed missions and Dashboard board notes, category filter on /missions (counts from the cached board, no new request), `missionClassAllows` mirror, guide text.
- [x] Local PostgreSQL 16 (PROD definitions + 0151): `t71.py` 32/32 ×3 fresh runs + replay; 49k airports: refresh 0.2 s, board 8 ms; `tsc --noEmit` clean, `missions.test.ts` 18/18, `vite build` OK.
- [ ] 0163 on PROD (before the frontend), push the files, then `SELECT public.refresh_class_missions();` and check `SELECT aircraft_class, count(*) FROM special_missions WHERE status='OPEN' GROUP BY 1`.
- [ ] Calibration after ~1 week: `mission_class_open_target`, distance bands and `mission_class_payout_mult` in /admin → Rules; watch completed missions in the ledger against normal routes.

## CR-72 — Airframe runway minimums from published data (player feedback point 2)
- [x] Decisions (Maciek, 2026-12-15; report `audits/player-feedback-2026-12-14/pkt2-nawierzchnia-pas`): surface stays the primary filter (`unpaved_capable`, CR-61 unchanged); one generous landing minimum per airframe from cited data: GA/STOL = published landing ground roll x 1.5, T4+ = EUROCONTROL APDB landing distance x 1.0, never higher than before; no source = unchanged (9 types, A359 outlier). Take-off is never blocked by runway length (the game does not know the load).
- [x] Finding: every runway gate reads `aircraft_types.minimum_runway_ft`, so the change is a catalogue update, not 10 function patches. PROD: old GA minimums blocked 20-56 % of 31,720 airports (C172 6,452, C208B 11,410, PC12 13,308).
- [x] `docs/sql/0164_cr72_airframe_runway_minimums.sql` (manual, replayable, one transaction): columns `minimum_runway_source`, `minimum_runway_is_estimate` (DB only, not shown in the UI), `minimum_runway_prev_ft` (rollback); 69 types updated only where the old value is still present; `mission_runway_ok` skips the length check for departures (anchor `/*CR72:dep*/`); `flight_quote_without_fobs` loses 'Origin runway is too short' (anchor `/*CR72:origin*/`, asserted exactly once).
- [x] Frontend: market card shows "Surface" and "Min runway" for every airframe (rent, lease, buy), from the cached catalogue, no new request; guide text; `types.ts`.
- [ ] 0164 on PROD (before the frontend), push the files.
- [ ] Later: replace approximate GA values with POH/AFM figures one by one (`UPDATE ... minimum_runway_source`, `minimum_runway_is_estimate=false`); water/amphibian airframes need a new catalogue type (not in this CR).

## CR-69 — Airport T repair (starter rows) + admin Airport T-tool
- [x] Finding (PROD Q3/Q4/Q9): KLGA at T3 (140 pax pool) was a data error, not a scale error. 106 rows had `data_source = 'starter'` (`airport_type = 'unknown'`, `size = 3` from the column default in drizzle 0001) and were never reclassified because `scripts/import-airports.py` only covers Europe. Same OurAirports curve as everywhere else gives T7 for 49 and T6 for 49 of them (KLGA 6; KJFK, KATL, KORD, PANC, OMDB, VHHH, ZSPD 7), T5 for KASE, KOSH, PAJN, YAYE, T4 for CYTZ, KEYW.
- [x] Decisions (Maciek, 2026-12-14): fix the data, do not add `pax_class` / `cargo_class` or any external traffic statistics for now (no sources, years or numbers in the UI; fewer inputs to defend); pools keep following `size`; CR-65 bar target of a changed airport is recomputed from the new pools and the bar restarts at the current level; no ±2 limiter.
- [x] `docs/sql/0160_cr69_airport_size_admin.sql` (manual, replayable; requires 0155 and `is_admin()`): `airports.size_locked`, append-only `airport_size_log`, `admin_airport_size_get(icao)` (T, type, runway, pax / belly / freighter pools, last change) and `admin_airport_size_set(icao, size 1-7, reason)` (admin only, reason required, locks the row against re-imports, logs, recomputes the CR-65 target). Pools are read live from `size`, so nothing else is recalculated; frozen quotes, settled flights and accepted missions are untouched.
- [x] `docs/sql/0160b_cr69_starter_airports.sql` (manual, replayable; requires 0160): updates 104 of the 106 starter rows (`WHERE data_source = 'starter' AND size = old`, so a manual fix is never overwritten); TFFJ and VNLK (runway < 2500 ft, OurAirports calls them medium) are left alone. Review list: `LISTA_103_starterow.csv` in the audit folder.
- [x] Frontend: Admin → "Airport T-tool" (`AdminAirportSize.tsx`, `admin-airport-size.ts`): ICAO → Load → T1-T7 → reason → Save. Read only on click, no polling. `scripts/import-airports.py` skips `size_locked` rows.
- [x] Local PostgreSQL 16 (stub): 0160 ×2 and 0160b ×2 replay, KLGA 3→6 (pool 140→1660), CR-65 target and bar reset, rejects bad size / missing reason / unknown ICAO / non-admin.
- [x] 0160 and 0160b on PROD, T-tool frontend pushed (CR69 -1- … -4-). SQL files added to `docs/sql/` with CR-69b.
- [x] Manual: VNLK (Lukla) to T2 in the T-tool.

### CR-69b — T tuned from published passenger traffic (raise only)
- [x] Data (files in the audit folder `zrodla/`): FAA CY2024 Commercial Service Enplanements ×2 (estimate of two-way traffic), Eurostat `avia_paoa` 2024 passengers carried; 909 airports matched to ICAO through OurAirports. PROD sizes read with Q10/Q11 (read only).
- [x] Decision (Maciek, 2026-12-15, option A): raise only, nobody goes down. Thresholds (game settings): T7 ≥ 20 M pax/yr, T6 ≥ 5 M, T5 ≥ 1 M, T4 ≥ 100 k. Map tooltip unchanged; one line in Airport details only.
- [x] `docs/sql/0165_cr69b_airport_traffic_tuning.sql` (manual, replayable; requires 0160): `airports.traffic_note`; 68 airports raised (26× T7 e.g. KCLT, LEBL, KSEA, KSFO, KEWR, KBOS, EIDW, KLGA; 3× T6 LMML, BIKF, LBSF; 23× T5; 16× T4), `size_locked = true`, logged in `airport_size_log`, CR-65 target recomputed and bar restarted. Skips rows already locked or no longer at the expected T.
- [x] Frontend: Airport details → Passenger pool tile shows the note (`airport-traffic-note.ts`, read on open, staleTime 24 h, not in the radar projection); Guide → "Fuel and passenger supply" explains T and the 2024 basis. Cargo hubs (separate freighter class) deliberately left for later.
- [x] Local PostgreSQL 16 (stub): 0165 ×2 replay (second run 0 rows), locked airport skipped, CR-65 bar reset; `tsc` clean apart from the existing `waitFor` test error.
- [x] Run 0165 on PROD, push the files, optionally `SELECT public.radar_snapshot_refresh(true);`.


## CR-73 — Special missions on the existing flight card (Discord #flights-logbook)
- [x] Decision (Maciek, 2026-12-15): no separate #airline-news posts and no limits — a completed special mission is added as one line to the flight card that CR-59b already sends. Nothing new is enqueued, so there is no extra spam; the card keeps the 30 min delay, the flight re-check (PIREP review / ACARS invalidation), the pilot opt-out and the channel cap.
- [x] `docs/sql/0166_cr73_flight_card_mission_line.sql` (manual, replayable; requires 0144/0145 and the CR-50/CR-65 tables): helper `discord_feed_mission_line(flight)` (read-only, never throws, not executable by clients) + a one-line patch of `discord_feed_render` (anchor on the `Arrived at` line, marker `/*CR73:mission*/`, stops if the anchor is missing). Line: `★ Special mission · Medevac / AOG parts run / Charter / Relief / Crisis relief · <Local Ops title> · on time · 2h 10m before the deadline` or `delivered late`; relay: `★ Relay freight leg → <final airport>`; Airport Special Ops: `★ Airport Special Ops shipment → <airport> · delivered`. No SC amounts. Switch: `discord_feed_config.flight_mission_line` (default true). The Local Ops title is escaped like every other feed text.
- [x] Replay note: 0144 and 0145 still hold the full old copy of `discord_feed_render`; after replaying either of them run 0166 once more (idempotent).
- [x] Local PostgreSQL 16 (stub, migrations to 0155 + 0144/0145/0146/0148): 0166 ×3 + replay of 0145 then 0166 again; `tests_local/t73.sql` — plain flight unchanged, Medevac on time with spare, AOG late, relay leg, Airport Special Ops, markdown/mention neutralised, non-completed mission hidden, switch off, helper not executable by clients, no new outbox kinds. No frontend change, no new queries.
- [x] Run 0166 on PROD (SQL Editor), then check the next flight card of a mission in #flights-logbook. Optional later: the same line on AIRLINE_DEBUT / LANDING_RECORD cards, or a "special missions completed" count in the 09Z/21Z digest.

## CR-74 — Dashboard Home base panel (T, level, daily cap, 2 Satellite FBOs)
- [x] Decisions (Maciek, 2026-12-15; report `audits/home-base-panel-2026-12-15`): full version (airport class T chip, level as split-flap `L2`, development bar, "Your airline today x / 20 %", both Satellite FBO slots with the same data, free slot with "Open a Satellite FBO →"); section name "Satellite FBOs"; a Refresh button on the card instead of opening the radar.
- [x] `docs/sql/0167_cr74_home_base_panel.sql` (manual, replayable; requires 0155 and 0162): ONE read-only function `my_bases_development(p_company)` (SECURITY DEFINER, own company only, 42501 otherwise): home base + open FBOs (<= 3 airports), level, bar %, frozen, today's share of the owner cap (same predicate as `airport_development_card`), `enabled`, `max_level`, `cap_pct`, UTC `day`. Nothing else replaced; no change to ingest, facts, levels, quotes or settled flights.
- [x] Egress: +1 RPC (~0.4 KB) on the Dashboard, `staleTime` 30 min, no polling, no focus/reconnect refetch; invalidated only with `dashboardRefreshKeys` (own landing); the Refresh button has a 30 s cooldown. T, ICAO and the satellite list come from caches the Dashboard already holds. A cached "today" from yesterday is shown as 0 after 00:00 UTC (no timer).
- [x] Frontend: `HomeBasePanel.tsx` (new), `dashboard.tsx`, `airport-development.ts` (`myBasesDevQuery`, `myBaseToday`, `untilUtcMidnight`), `dashboard-operations.ts`, `guide.tsx`; works before 0167 (panel shows ICAO + T only) and with `airport_dev_enabled` off (no bars).
- [x] Local PostgreSQL 16 (stub): 0167 ×2 replay; owner A sees home + 1 open FBO (closed FBO skipped), voided / yesterday / other-level / other-owner facts not counted, foreign company -> 42501, anon -> 28000, no state -> L1 / 0 %, cap and enabled follow economy_config. `tsc --noEmit` clean; vitest `airport-development` + `dashboard-operations` 17/17.
- [x] 0167 on PROD (before the frontend), push the files, open the Dashboard.

## CR-75 — Balanced Dashboard row (Airline card, roll-up chart) + top bar
- [x] Decisions (Maciek, 2026-12-15; report `audits/dashboard-balance-2026-12-15`): left card = airline name + ICAO as split-flap + "Airline profile & dossier →" button, Balance & liquidity ("Obligations covered ~N weeks", not "Runway"), Airline reputation with component bars (moved from the page heading); lower half of the middle card = weekly roll-up (4 blocks of 7 days ending today) with a Net / Revenue-Costs / Cumulative switch; top bar: "Pilot's Guide" with text, profile chip says "Pilot profile" (it was the airline ICAO, which opens the PILOT profile).
- [x] Zero requests, zero SQL: everything is derived from `companyResultsQuery` (30 daily rows), `bases.health` and `companyReputationQuery`, all already cached by the Dashboard. "Net" is the operating result (lease deposits and aircraft purchases are assets and never appear in it). Obligations covered = balance / committed per week (leases, FBOs only; the tooltip says so; the bar turns amber under 4 weeks).
- [x] Frontend: `AirlinePanel.tsx` (new), `CompanyResults.tsx` (roll-up half, flex fills the card height of the Home base card), `dashboard-rollup.ts` (+ test), `dashboard.tsx` (heading "Operations Center", reputation badge and dossier button removed from it, restructure button kept in the Airline card), `AppShell.tsx`.
- [x] `tsc --noEmit` clean, `vite build` OK, vitest 989/990 (the failing `dynamic-freight-sql` test and the empty `route-saturation-sql` file also fail on `main` before this change), `dashboard-rollup.test.ts` 5/5.
- [x] Push the files; check the Dashboard at desktop and < 1024 px (cards stack, heights equalise from `lg`).
- [x] Later (optional): pilot callsign in the top-bar chip (needs it in the already loaded profile row); reputation trend arrow (needs `company_reputation_events`).

## CR-76 — Pilot influence on airline reputation (opt-in) + anti-sabotage limits
- [x] Trigger (Maciek, 2026-12-16; report `audits/pilot-sabotage-2026-12-16`): a Roster / Freelance pilot (second or third account) could cancel or abandon flights in series and drag the airline's CR-55 rating down (10 airborne cancels ≈ 70 → 42, rebuilding takes ~14 good flights). PROD had no pilots at the time, so this is preventive.
- [x] Decisions (Maciek): D1 a pilot's influence on the airline rating is **off by default** for Freelance and Roster, the owner switches it on per pilot (and dismisses a troll with no rating consequence); D2 a pilot holds **one** active flight (DISPATCHED / EN_ROUTE / DIVERTED) across all airlines, like an owner; D3 the first deliberate event (CANCEL_AIRBORNE / ABANDON / INVALIDATED) of an enabled pilot switches the influence off automatically and lights the owner's dot; D4 only the owner may abandon a diverted contract; D5 dismissal cancels flights not yet started (neutral) and makes airborne ones neutral (`NOT_MEMBER`); the trial-flights idea was dropped (opt-in replaces it).
- [x] `docs/sql/0168_cr76_pilot_reputation_influence.sql` (manual, replayable; requires 0139/0153, 0143, 0064, 0083; anchors `/*CR76:apply*/`, `/*CR76:abandon*/`, `/*CR76:dismiss*/`, `/*CR76:apps*/`, `/*CR76:card*/`): `pilot_reputation_influence` (row = ON), `companies.pilot_alerts`, `company_reputation_events.pilot_id` (new rows only), config `pilot_max_active_flights` (1), triggers `r76_stamp_influence` (freezes `estimate.reputation_pilot.influence` at dispatch), `r76_pilot_active_limit` (advisory lock per pilot, P0409), `r76_event_pilot`, `r76_event_autooff`, `r76_membership_cleanup`; RPC `set_pilot_influence`, `mark_pilot_alerts_seen`, `company_pilots` (+ `influence`, `trail`, open-airline freelancers), `cr76_pilot_trail` (30-day count of deliberate cancels); `reputation_apply` gate: PILOT_OFF (influence off at dispatch) / NOT_MEMBER (left or dismissed after dispatch), FREELANCER_OFF still wins, owner flights untouched.
- [x] Frontend: `PilotApplicationsPanel.tsx` (switch "Counts for reputation" per pilot, trail line on applicants / pilots / career card, clears the alert on open), `AppShell.tsx` dot (+ `pilot_alerts` from the already loaded `companyQuery`), `DivertControls.tsx` (`canAbandon`; Crew ops passes true only for PERSONAL), `crew.tsx` + `guide.tsx` notes, `reputation.ts` labels, `recruitment.ts`, `pilot.functions.ts`, `types.ts`. No new polling, no new queries on other screens.
- [x] Local PostgreSQL 16 (drizzle chain + 0139/0153/0143 test copies + 0168, 2× replay): 48/48 (default OFF, owner flights untouched, opt-in checks, freeze at dispatch, global limit incl. parallel dispatch, PERSONAL exempt, auto-OFF, dismissal and leave, abandon guard, FREELANCER_OFF wins, open-airline freelancer, grants/RLS, configurable limit); `tsc --noEmit` clean, vitest recruitment 6/6.
- [x] 0168 on PROD (Q: `proname`/`/*CR76:` check in the file footer), then frontend push; replaying 0139/0153/0143/0064 requires re-running 0168.
- [x] Later (optional): pilot-side "influence ON/OFF per airline" badge in /profile (needs `my_pilot_profile` patch); minimum ACARS flights to apply (`companies.min_applicant_acars_flights`).

## CR-77 — Cargo transit (landed cargo feeds the destination pool)
- [x] Finding (PROD config 2026-12-16, audit `audits/cargo-transit-2026-12-16`): PAX keeps 40–60 % of arrivals in the destination pool (`dissolve_min/max` 0.4/0.6, `transit_cap` 1.5); belly cargo and the freighter terminal had no equivalent (landing added nothing, only the CR-04 feeder credit changed a multiplier) and belly refill was 0.001/h (~42 days).
- [x] Decisions (Maciek, 2026-12-17): belly keep 30–50 % (not 40–60 %), belly refill 0.005/h, freighter terminal gets a small transit (15–30 %, own ceiling 60 %) so a heavy does not leave a T5/T6 terminal empty; all values `economy_config` sliders.
- [x] `docs/sql/0169_cr77_cargo_transit.sql` (manual, replayable; requires 0027, 0115; anchor `/*CR77:transit*/` after the PAX pool line in `settle_flight`): `cargo_transit_credit(flight)` (service_role only; deterministic per-flight share from the flight id hash, never raises a pool above the ceiling, never lowers one above it; skips missions, relay/Special Ops, ferry, zero cargo; WEB_MANUAL × `cargo_transit_web_factor`; lock order PAX pool → cargo pool); 8 keys with CHECK `cargo_transit_config_bounds`; `cargo_refill_per_hour` 0.001 → 0.005. Switch off instantly with `cargo_transit_enabled = 0`. Frozen quotes and settled flights untouched.
- [x] 0169 on PROD (post-check in the file footer), then push `admin-rules.ts` + `guide.tsx`.
- [x] Follow-up (not in 0169): PIREP-review CLAWBACK (0146) does not take back PAX transit or CR-77 cargo credit; known belly double return in `acars_invalidate` + `release_cancelled_mission` (CR-43 report note) to be verified with `PROD_readonly_Q1.sql` Q3.


## CR-79 — Airport T-tool recounts the development bar (no more reset to 0)
- [x] Finding (2026-12-17, audit `audits/airport-dev-recalc-2026-12-17`): `admin_airport_size_set` (CR-69), 0160b (starter rows) and 0165 (CR-69b) recomputed the CR-65 bar target from the new pools and set `progress = 0` (CR-69 decision D3). The facts behind the bar were never deleted: `airport_dev_facts` keeps every counted flight (pax, cargo_kg, weight, owner, UTC day, level, voided), so the bar can be rebuilt.
- [x] Decision (Maciek, 2026-12-17): "Recount traffic at new T" — the current level's counted flights are measured again against the new-T target, owner daily cap (`airport_dev_owner_daily_pct`) replayed per owner and UTC day, frozen periods count 0, voided facts stay out. Levels already reached are never lowered; a bar >= 100 % levels up at the next 03:15 UTC tick. Not replayable: decay drain (switch OFF) and past changes of the cap value (current value used).
- [x] `docs/sql/0171_cr79_airport_dev_recalc.sql` (manual, replayable, one transaction; requires 0155, 0160): `airport_dev_recalc_log` + `airport_dev_recalc_backup` (old raw_pct / credit for rollback), `airport_dev_recalc_rows` (read-only replay; modes `recount` / `restore`), `airport_dev_recalc(icao, mode, apply, source, by)` (service_role only; apply = false is a dry run without lock or write), `admin_airport_dev_recalc(icao, apply, mode)` (admin), `admin_airport_size_set` patched (marker `/*CR79:recount*/`: target from new pools, then recount instead of `progress = 0`). Aborts if `admin_airport_size_set` is neither the 0160 nor this version.
- [x] `docs/sql/0171b_cr79_airport_dev_backfill.sql`: recount of every airport that appears in `airport_size_log` (0160b, 0165, T-tool). Dry-run query in the file header (READ ONLY transaction). Second run changes nothing.
- [x] Frontend: T-tool shows the recount result after Save, plus "Preview bar recount" (writes nothing) and "Recount bar"; read on click only, no polling, no cache. `admin-airport-size.ts`, `AdminAirportSize.tsx`.
- [x] Local PostgreSQL 16 (stub): 22/22 (dry run writes nothing, KLGA T3 -> T7 recount, cap replay, frozen window, stint cut by ADMIN_SET, voided untouched, max level skipped, backfill + replay 0 changes, replay of 0171, non-admin 42501, grants); `tsc --noEmit` clean.
- [x] 0171 on PROD, dry run of 0171b, then 0171b, then push the files.

## CR-80 — SC flow guard (one anti-laundering module for every player-to-player SC flow)
- [x] Audit (2026-12-17, report `audits/cr45-commercial-fbo-2026-12-17/RAPORT_CR45_CR80.md`): open doors between players were CR-54 guest MRO (own caps only), the P2P used market (asking price 0.90–1.10 × market value: a round trip between two accounts moves 20 % of the aircraft value, enough to drain a multi-account's starting grant), stakes (fair price, low risk) and, next, CR-45 concessions and CR-81 alliance commissions.
- [x] `docs/sql/0172_cr80_sc_flow_guard.sql` (manual, replayable; requires 0028, 0138): `sc_flow_channels` (enabled / log_only / pair and payee weekly caps per door), append-only `sc_pair_flows` (UNIQUE channel+ref = idempotency), `sc_linked_users` (admin-marked linked accounts = 0 on every channel), `sc_flow_eligible` (>= 7 days and >= 5 settled ACARS flights), `sc_flow_guard(channel, payer_user, payee_user, amount, ref, payer_company, payee_company)` → allowed amount (never raises for business reasons, pair advisory lock `sc_flow_pair_lock_key`, global pair cap `sc_flow_pair_weekly_cap_all` across enforced channels). Admin RPCs `admin_sc_link_users` / `admin_sc_unlink_users` / `admin_sc_channel_set` / `admin_sc_flow_pairs` (keyset) / `admin_sc_flow_pair`. Anchors `/*CR80:mx*/` (CR-54 owner share passes the guard) and `/*CR80:p2p*/` (a P2P sale whose spread the guard would cut is refused; at market value it always sells).
- [x] Pairs are USERS, never companies. Channels: FBO_GUEST, GUEST_MRO, P2P_AIRCRAFT (enforced), ALLIANCE_COMMISSION (off until CR-81), STAKE (log only, not wired). New callers lock with `sc_flow_pair_lock_key` in ascending order with their own keys before calling the guard.
- [x] 0172 on PROD (after the read-only anchor check Q1 in the report), then 0173.
- [x] Admin UI for `admin_sc_flow_pairs` / linking (RPCs ready, no screen yet).
- [x] Follow-ups (decision needed): `restructure_company` re-grants starting capital without a limit and liquidates owned aircraft at purchase price; STAKE wiring; automatic linking from the signup gate (same IP / Turnstile).

## CR-45 — Commercial FBO tiers (the host earns a concession on rival traffic)
- [x] `docs/sql/0173_cr45_commercial_fbo.sql` (manual, replayable; requires 0172, 0051, 0129, 0138, 0155, pg_cron): `company_fobs.commercial_tier` 0–3 (T1 Open Ramp: any open FBO; T2 Full Service: fuel contract + airport L2; T3 Hub Terminal: public Maintenance Bay L2 + airport L3; airport levels only while CR-65 is on), one-off setup per step × size multiplier (`FOB_COMMERCIAL`, sink), extra weekly upkeep (launch values 1 500 / 3 500 / 7 000, raise with traffic) in `fob_weekly_cost` (anchor `/*CR45:upkeep*/`), 7-day tier cooldown, downgrade without refund, switch `fbo_commercial_enabled` (default false).
- [x] The guest pays nothing extra: quotes, settlement and frozen estimates untouched. `r45_stamp_concession` (BEFORE INSERT on flights) freezes `estimate.fbo_concession` (endpoint base = arrival landing + handling/2, departure handling/2 + fuel uplift for the fuel rate; hosts of other users, max 4, tier weights 1/2/3; none where the guest has its own FBO). Deferred `flights_fbo_concession` accrues per flight × FBO × endpoint (ACARS, ≥ 20 NM, payload, no divert) through `sc_flow_guard('FBO_GUEST')` and a per-FBO weekly cap; CR-60 clawback voids it inside the 48 h hold; pg_cron `smoothsky-fbo-concessions` (40 3 * * *) pays one `FBO_CONCESSION` row per FBO as its owner (`act_as`).
- [x] Frontend: `CommercialFboPanel.tsx` on /bases (collapsed; shows last-30-day rival traffic, estimated earning and payback per tier before an upgrade; `fbo_commercial_summary` only when opened, staleTime 5 min, no polling), `commercial-fbo.ts` (+ test), `commercial-fbo.functions.ts`, `bases.functions.ts` (loads `commercial_tier`, works before 0173), `bases.tsx` (panel + commercial upkeep in the weekly line).
- [x] Local PostgreSQL 16 (stub with live bodies of mx_perform / buy_used_aircraft / fob_weekly_cost): 0172 + 0173 each run twice, 99/99 (guard reasons and caps, idempotency, append-only, grants, guest MRO, P2P round trip refused, tier rules and costs, stamping, split by weight, every skip rule, linked host cut, FBO cap, clawback, payout + ledger chain, 12 parallel settlements without deadlock); `tsc --noEmit` clean, vitest 18/18, `vite build` OK.
- [ ] Run Q2 (fee volume per airport) on PROD and calibrate rates / caps before switching `fbo_commercial_enabled` on.
- [ ] Follow-ups: CR-35 registry "services legend" with the commercial tier; /guide paragraph.

## CR-82 — Production Boom: shared, delayed, with a real delivery threshold; clean radar by default
- [x] Decisions (Maciek, 2026-12-18; report `audits/boom-delay-2026-12-18`): the boom is **shared per airport** (not private, it generates traffic and is shown on the map), starts **12 h after** the delivery that earns it (`freight_boom_delay_hours`), lasts `freight_boom_duration_hours` (48), bonus ceiling `freight_boom_rate_bonus` 0.25 -> **0.30** (only if still at the old default). Threshold: matched specialist kg of **all** companies delivered to the airport within 24 h >= `greatest(floor 100, least(5 % x cargo_capacity, cap 300))`, so a T7 hub accepts ordinary 350 kg belly loads while 1 kg of GA cargo starts nothing.
- [x] `docs/sql/0175_cr82_boom_delay.sql` (manual, replayable; requires 0084, 0095, `cargo_capacity`, `economy_number_or`): tables `airport_industry_booms` (one row per airport: starts_at, expires_at, source flight / company, category) and `airport_boom_deliveries` (voidable, 14 d retention); `airport_boom_active()`, `airport_boom_threshold()`; `start_production_boom()` body replaced (BUILDING = no reset, ACTIVE = refresh to now()+duration, expired = new delay; advisory lock per airport; never blocks settlement); CLAWBACK trigger `airport_boom_clawback` voids the delivery and removes a boom the rest no longer justifies; text patch of `flight_quote_cargo` / legacy `apply_freight_bonus` (stops if the anchor is missing); `airport_booms_public()` (<= 200 rows, no company data). Old private booms are carried over as active. Frozen quotes, settled flights and `company_ledger` untouched. Rollback knobs: delay 0, floor 0, pct 0.
- [x] Frontend: `airport-booms.ts` (one query, 10 min, no polling), `radar-layers.ts` (**map opens clean**: tiles, airport dots and live flights OFF, choice kept in localStorage, grid cells not requested while tiles and dots are both off), cog marker (still while building, slow rotation while active, reduced motion = still) + cog badge on tiles / chips, line in the airport card, `FreightProfileCard.tsx` (building / active, only an ACTIVE boom changes the bonus), admin fields for the five new keys.
- [x] Local PostgreSQL 16 (stub): 38/38 (T7 350 kg, GA 1 kg / 61 kg / two companies, window, building no-reset, active refresh, expiry, clawback source / non-source, delay 0, bounds, privileges, anon, replay x3). `tsc --noEmit` clean apart from the existing `waitFor` test error; vitest `airport-booms` + `radar-layers` + `admin-rules` 31/31. UI not run in a browser.
- [x] 0175 on PROD, push the files, then check Admin -> Economy (new boom keys) and the radar after the first matched delivery.
- [x] Later (optional): pause the 60 s live-flights poll while the Live flights layer is off (the header counts and the departures board use the same query).

CR-83 — Bizjet charter aircraft rate (mission pay per flight hour)

- [x] - Finding (Maciek, 2026-12-19): Bizjet - T4 charters paid per flight hour about the same as General Aviation (≈1 400–2 300 SC/h vs 1 000–2 100 SC/h) while a T4 jet costs 3–6× more per hour (fuel 90–680 gph vs 9–90 gph, lease 1 800–6 800 SC/week). Cause: charter_mission_payout (0089) = 2 500 SC fixed + 0.18 × 1.35 × PAX × NM, blind to tier and speed; bizjets seat as many PAX as GA, and the fixed fee is spread over 2.5–3 h of a typical Bizjet mission (300–1 800 NM) instead of 1–1.5 h of a GA one (60–500 NM). Model: most T4 types lose money per hour on an average Bizjet charter.
- [x] - docs/sql/0177_cr83_bizjet_charter_rate.sql (manual, replayable; requires 0089, 0163; anchor /*CR83:pay*/ in refresh_class_missions): new key mission_class_charter_nm_rate (JSON per pill, BIZJET_T4 = 5.0 SC/NM, others 0); new pill CHARTER missions pay charter_mission_payout + NM × rate, then the existing pill multiplier and 0.9–1.1 spread, frozen at creation. Unchanged: payouts of existing missions, frozen quotes, settled flights, Local Ops, crisis, MEDEVAC/AOG, regular quotes, ACARS.
- [x] - Bizjet hub destinations (Maciek, 2026-12-19): mission_bizjet_hubs (30 ICAO: 15 Europe by 2023 bizav traffic, 15 US by 2025 ARGUS departures) and mission_bizjet_hub_share 0.3; a new Bizjet mission takes a hub as destination when one is in its NM ring and the runway fits (anchor /*CR83:hub*/), otherwise the random pick as before. Local test: 32 % of new Bizjet missions to hubs.
- [x] - Frontend: one sentence in the Mission rules hint (missions.tsx). No new queries.
- [x] - Local PostgreSQL 16 (stub, real 0163 generator): GA payouts identical with the same seed, Bizjet +5.0 SC/NM (avg 5.80 → 12.22 SC/NM), re-run = NOTICE.
- [x] - PROD: read-only Q1 (config, anchor, last-30-day charter results per pill/type), then 0177, then push missions.tsx; re-tune the rate from Q1 C if real fuel/fees differ from the model.


CR-84 — Airport names on the mission board

- [x] - Request (Maciek, 2026-12-19): /missions showed only ICAO codes for origin and destination; show the airport name next to each.
- [x] - docs/sql/0178_cr84_mission_airport_names.sql (manual, replayable; requires 0163; anchor /*CR84:names*/ in get_mission_board): every board row gets origin_name / destination_name (airports.name by PK) in the same RPC call. No new query from the front, no N+1, about +60 B per row under the existing 10 min cache. Unchanged: missions, frozen payouts, quotes, settled flights, accept/cancel, grants.
- [x] - Frontend: missions.tsx MissionRoute (ICAO + name, long names cut with an ellipsis, full text on hover) in board rows, the accepted mission, the abandon dialog and the Completed list; Mission type gets two optional fields (missions.ts). Without 0178 the page still shows ICAO only. tsc clean.
- [x] - PROD: read-only Q1 (anchor count = 1), then 0178, then push the files.


CR-85 — Real-weather ops (METAR at the landing airport vs the simulator)

- [x] - Request (Maciek, 2026-12-19, roadmap review idea 3): reward landings in real difficult weather without favouring online networks; the Flight Debrief draws "METAR vs simulator" and shows MATCH + bonus when the lines overlap. Report `audits/real-weather-ops-2026-12-19/RAPORT_CR85_real_weather.md`.
- [x] - docs/sql/0179_cr85_real_weather_ops.sql (manual, replayable; requires 0139/0153/0168, 0144/0145/0166, 0146; anchors /*CR85:landing*/, /*CR85:punct*/ in reputation_apply, /*CR85:wxrec*/, /*CR85:wxline*/ in discord_feed_render): server-only `flight_weather_ops` (one fact per flight, FINAL immutable); `acars_weather_target(key)` (anon, key-checked) and `weather_ops_stage(...)` (service_role only — players can never write METAR); AFTER UPDATE trigger `cr85_weather_ops` (EN_ROUTE → COMPLETED, ACARS) → `weather_ops_finalize`: METAR valid at touchdown, conditions from METAR only (crosswind vs the final approach track ≥ 15 kt (+1, ≥ 25 kt +2), gusts ≥ 25 kt, IFR +1 / LIFR +2, snow / freezing, thunderstorm; level ≤ 3); MATCH = simulator wind on short final within ±10 kt / ±30° of the METAR AND the drift check (ground track from positions vs heading must show the crab of the reported wind; position jumps fail). Only MATCH + level ≥ 1: CR-55 landing component × (1 + 0.10 × level), late arrival not rated (note WEATHER), `WEATHER_OPS_BONUS` = min(3 000, revenue × 3 % × level) (no review flags, not HARD, ≥ 20 NM, ≤ 3 per company per 24 h), weather line on the #flights-logbook card, "Crosswind record" (LANDING_RECORD, payload.record = CROSSWIND). Everything else (CAVOK, clear-sky simulator, old ACARS, no METAR) is rated exactly as before. 15 `weather_*` keys, switch `weather_ops_enabled`.
- [x] - Worker: `src/lib/metar.ts` (raw METAR parser, nearest station ≤ 20 NM), `src/lib/weather-ops.server.ts` (aviationweather.gov bbox query, edge cache per airport 10 min, 3.5 s budget, never blocks the PIREP), `acars-gateway.ts` (`wx` in the PIREP schema, dropped when malformed, stripped before `acars_pirep`). `acars_pirep` / `settle_flight` unchanged.
- [x] - Frontend: Flight Debrief `WeatherOpsPanel` (wind lines draw themselves, METAR tolerance band, gust line, MATCH stamp, crosshair tooltip, readout table, raw METAR); one RPC `get_flight_weather_ops` when the dialog opens, staleTime Infinity, no polling. Pilot's Guide block "Real weather (METAR match)" (ACARS chapter).
- [x] - ACARS 1.6.0: approach samples every 5 s below 3 000 ft AGL (last 60), sent once with the PIREP; MSFS AMBIENT_WIND_* / AMBIENT_VISIBILITY every 2 s (optional), X-Plane wind derived from ground vs air velocity (`true_airspeed`, `local_vx/vz`, `psi`).
- [x] - Tests: local PostgreSQL 16 72/72 (replay, grants, MATCH / fake wind / teleport / clear-sky / old ACARS / stale METAR / wrong airport / HARD / flags / daily cap / IMC visibility / sanitising, reputation patches, Discord render), vitest 87/87 (METAR parser, station pick, chart model, PIREP schema, existing ACARS suites), tsc clean, vite build OK; ACARS t_wx_160 17/17 + 1.4.0 pause suite + 1.5.0 in-game suite on 1.6.0.
- [ ] - PROD: read-only Q1 (anchors exactly once, settle_flight writes status + settlement in one UPDATE), 0179, push files, check `SUPABASE_SERVICE_ROLE_KEY` on the Worker, release ACARS 1.6.0. After 2 weeks: share of MATCH vs MISMATCH, bonus volume (`WEATHER_OPS_BONUS`).
- [ ] - CR-85b (decision pending): de-icing at the departure airport (origin METAR at take-off + simulator OAT/precipitation, sink with a discount at an own FBO).


CR-85a — Delay tolerance for METAR-matched flights (follow-up to CR-85)

- [x] - Request (Maciek, 2026-12-19, before the first test flight): flying with real weather can mean a delay (real wind aloft is stronger than the destination METAR shows); should a delay cancel the weather bonus? Decision: level 1-3 MATCH already exempts a late arrival from punctuality (CR-85); a MATCH at level 0 now gets a punctuality tolerance too.
- [x] - docs/sql/0180_cr85a_weather_punct_tolerance.sql (manual, replayable; requires 0179; anchor /*CR85a:tol*/ in reputation_apply): `weather_ops_punct_tol(flight)` = 1 + weather_punct_tol_pct (0.15) for MATCH at level 0 when the METAR shows >= weather_punct_tol_min_wind_kt (8 kt, gusts count) and the simulator wind on final was at least half of it; reputation_apply stretches the scheduled block (on-time window and zero point) by it. `get_flight_weather_ops` returns `punct_tol`; Debrief and Pilot's Guide say so. Rollback: weather_punct_tol_pct = 0.
- [x] - Considered and NOT done (anti-tailwind rule, "> 80 kt tailwind = no punctuality bonus"): arriving early already gives nothing (CR-55: below 75 % of the estimate punctuality is not rated, otherwise it is capped at 100, the same as on time) and acars_pirep rejects an average ground speed above 1.5 x cruise; the rule would need new ACARS data (TAS in cruise on MSFS) and would hit real jet-stream flights (100+ kt tailwinds are normal). The tailwind gain is fuel, left as is on purpose.
- [x] - Local PostgreSQL 16: 88/88 (CR-85 72 + 0180 replay/marker/grants + tolerance on / off / calm METAR / calm sim / no weather row / very late / switch / Debrief field); tsc clean; vitest 17/17.


CR-85c — Lighter direction check at light wind, METAR variable sector, "not credited" list, player-facing rules

- [x] - Trigger (Maciek, 2026-12-19, first test flight ENVA → ENKB, live METAR through SayIntentions / Strata Wx): METAR 100° 6 kt (070V140) vs simulator 161° 6 kt = "No match" (direction compared from 5 kt). The day was level 0 anyway, so nothing was lost, but the red verdict was misleading and direction at 6 kt is noise.
- [x] - docs/sql/0181_cr85c_weather_direction_evidence.sql (manual, replayable; requires 0179 + 0180; replaces weather_ops_finalize / weather_ops_stage / get_flight_weather_ops): direction compared only when both winds >= weather_match_dir_min_kt (5 → 8 kt, only while still at the default); the METAR variable sector (070V140) widens the accepted direction by weather_dir_sector_pad_deg (20°); conditions resting on wind or precipitation the simulator cannot confirm (CROSSWIND, GUSTS, WINTER, TS) are credited only when the direction WAS compared (from weather_dir_strict_kt = 5 kt), otherwise listed in `unverified` and not counted (IMC keeps its visibility check). New columns dir_checked / unverified (display only). Existing FINAL facts untouched.
- [x] - Worker/front: metar.ts parses `070V140` (vfrom / vto); Debrief shows the exact reason ("Wind direction differs by 65° (limit 30°): METAR 100°, variable 070°–140°, simulator 165°."), "Easy weather: nothing was at stake" on level 0, the not-credited conditions and a collapsible "How is this rated?"; Pilot's Guide chapter "Real weather (METAR match)" rewritten with the exact rules and a "Why did I get no match?" list; ready-to-post Discord explainer in the audit folder.
- [x] - Local PostgreSQL 16: 102/102 (CR-85 / 85a suites + ENKB case, 12 kt outside / inside the sector, no sector, snow without / with wind evidence, gusts at 6 kt / 4 kt mean, hand-tuned dir_min kept on replay, Debrief fields); vitest 21/21; tsc clean; vite build OK.
- [ ] - CR-85d (ACARS 1.6.1): simulator precipitation / temperature (MSFS AMBIENT PRECIP STATE / TEMPERATURE, X-Plane rain) so snow and thunderstorm can be confirmed at light wind.


## CR-86 — Legal documents, consent versions, GDPR export and account deletion (anonymisation)
- [x] Audit (2026-12-18, report `audits/legal-gdpr-2026-12-18/RAPORT_dokumenty_prawne_RODO.md`): no Terms, Privacy Policy, cookie notice or self-service deletion existed; the only deletion path (`admin_delete_user_and_company`, drizzle 0060/0061) HARD-deletes flights and ledgers, cancels other players' stakes and listings, and must not be used for accounts that have played. Fonts are loaded from Google servers.
- [x] `docs/sql/0182_cr86_legal_consents_account_deletion.sql` (manual, replayable): `legal_versions` (text in the repo, versions in the DB), append-only `user_consents`, `legal_status()` (records the sign-up acceptance from `raw_user_meta_data` on first call), `legal_accept`, `account_deletion_request` / `_cancel` (7-day grace) / `_execute` (anonymisation in one transaction: airline renamed "Closed airline XXXXXX" + `companies.closed_at`, profile identifiers wiped, ACARS key rotated, open listings cancelled, application texts removed, pending Discord posts dropped, beta e-mail and roles deleted; refuses while flights are DISPATCHED/EN_ROUTE; never touches flights, ledgers, leases, stakes), `account_deletion_mark_auth_deleted` (service role), admin keyset queue `admin_account_deletions`, `admin_email_recently_deleted` (HMAC tombstone, 12 months, lazy purge), `my_data_export()` (once per 24 h, no heavy JSONB).
- [x] Frontend: public `/terms`, `/privacy`, `/cookies`, `/supporter-terms` (static text in `src/components/legal/content.tsx`), `LegalFooter` (landing, /auth, AppShell), sign-up checkbox + metadata, `LegalReacceptDialog` (one cached `legal_status`, staleTime 1 h, no polling) with deletion banner, Pilot profile → `PrivacyPanel` (export, schedule/cancel/finish deletion), Admin → Account deletions; Admin "Delete" now uses the anonymising path + Auth soft delete (`deleteUser(id, true)`).
- [x] Local PostgreSQL 16: 38/38 (3× replay, consent from metadata, re-accept, editorial versions, append-only, grants, grace/cancel/execute, active-flight block, ledgers and settled flights untouched, idempotency, tombstone + purge, admin queue, export + rate limit); `tsc --noEmit` clean, `vite build` OK.
- [x] Operator data, support@smoothsky.net, Supabase region (EU West, Ireland) and 90-day log retention filled in. Decision (Maciek, 2026-12-20): no annual Supporter Club for now; Ko-fi donations only through 2027 while deciding whether to register a business.
- [ ] Lawyer review of the texts (and a Polish version).
- [x] PROD (2026-12-20): Q1 clean, 0182 run, files pushed (`d6f2f48`, re-accept dialog closed on /profile in `9918cef`). Verified by Maciek on PROD: existing account accepts both documents, schedule / cancel deletion, "my data" JSON export, new invited account sees the sign-up checkbox, admin Execute on a pilot-only and on an airline account. Q2: auth.users soft-deleted (e-mail/phone hashed, `deleted_at` set, 0 sessions, `auth.identities` row emptied by Supabase), tombstone + `auth_deleted_at` written, profile identifiers cleared.
- [ ] Follow-ups: self-host fonts (drop fonts.googleapis.com); add the legal pages to `sitemap.xml`; optional `starting grant` block for e-mails in the tombstone.


## CR-87 — Shareable Flight Card (organic growth: a public link that unfurls into a 1200x630 card)
- [x] Decisions (Maciek, 2026-12-20; report `audits/flight-card-2026-12-20/RAPORT_karta_lotu.md`): Worker is on a paid plan (server-side render); no SC amounts anywhere on the card; only the pilot who flew (`flight_career_facts.operator_id`, owner when NULL) can create it; callsign and "flight details" (airline, flight no., registration, mission, weather) are pilot switches, default on; no reward for sharing. Added by Claude: ACARS-tracked flights only (switch `flight_share_require_acars`), flights of 20 NM or more, 30 new cards per pilot per 24 h, HARD landings hide the touchdown by default.
- [x] `docs/sql/0183_cr87_flight_share_card.sql` (manual, replayable; requires 0128, 0144/0148, 0146, special_missions; optional 0179 for the weather chip and 0182 for the deletion hook, anchor `/*CR87:delete*/`): server-only `flight_shares` (frozen snapshot, no ids, no money, hidden fields are not stored; partial unique index = one active card per flight; revoked slugs stay revoked), `create_flight_share(flight, show_callsign, show_details, show_touchdown)` (authenticated; same eligibility as the Discord feed `discord_feed_flight_ok`; idempotent, a changed switch bumps `image_version`), `my_flight_share_for`, `revoke_flight_share`, anon `get_flight_share(slug)` (slug must match `^[0-9A-Za-z]{10}$`, 59-bit CSPRNG slug), trigger `cr87_review_revoke` (PIREP review CLAWED_BACK / CONFIRMED withdraws the card), `account_deletion_execute` patched to withdraw the user's cards. Route line = the SimBrief navlog stored at dispatch (`route_waypoints`, decimated to <= 60 points) or the great circle; the flown ACARS track is NOT stored anywhere, so the card never claims it.
- [x] Worker: `GET /f/<slug>` (static HTML, Open Graph + Twitter tags, noindex, CSP, "Join the beta on Discord", edge cache 5 min) and `GET /og/<slug>.png?v=<version>` (edge cache 1 h -> R2 `flight-cards/v1/<slug>-<version>.png` in the existing `AIRPORT_DIAGRAMS` bucket -> render once). Render = pure SVG (`flight-card-svg.ts`, Natural Earth 110m land, Inter + DejaVu Mono subsets in `public/fonts`) rasterised by `@resvg/resvg-wasm` (compiled module through Nitro unwasm; `vite.config.ts` passes `*.wasm?module` through the Vite SSR step). One anon RPC per cache miss; per-isolate render valve 40/min; withdrawn card -> 410 and R2 cleanup. Image outside `/api/` because `robots.txt` disallows it.
- [x] Frontend: `ShareFlightCard.tsx` inside the Flight Debrief (so Logbook and Dispatch both get it): switches, Create / Update, Copy link, Copy image, Download PNG, native Share, Unshare, preview from the same URL as `og:image`; one tiny `my_flight_share_for` read when the Debrief of a settled flight opens (staleTime Infinity, no polling), one RPC per click. Pilot's Guide sentence (Discord chapter).
- [x] Tests: local PostgreSQL 16 61/61 (grants, every refusal reason, operator NULL fallback, toggles really remove data, re-create after revoke gives a new slug, review trigger, deletion hook, limits, weather chip), vitest 28/28 (parser, geometry, SVG, page, handlers, real resvg rasterisation incl. the vertical-route panic regression), `tsc --noEmit` clean for the new files, `vite build` OK, run in a local workerd with a mock Supabase (PNG 1200x630, 410/404/503 paths, edge cache hit made no second RPC).
- [ ] PROD: Q1 (read-only: anchor `-- (f) access rows` exactly once in `account_deletion_execute`), run 0183, push files, `npm i` / bun install for `@resvg/resvg-wasm`, check the deploy log shows the wasm module, open one real card on Discord. After 2 weeks: cards created, page views from Cloudflare Analytics.
- [ ] CR-87b (later): "Request access" form with `?ref=<slug>` attribution (CR-67), portrait 1080x1350 variant, card for league records / season trophies, ACARS "share" link after PIREP, store a thinned flown track at settlement to draw the real path.

## CR-88 — Admin: Donations ON/OFF switch and grouped settings panel
- [x] `docs/sql/0184_cr88_site_settings.sql`: table `site_settings` (RLS on, no grants), key whitelist `donations_enabled`; RPCs `site_public_settings()` (anon + authenticated, whitelist only), `admin_site_settings()` and `admin_set_site_setting(key, boolean)` (both `is_admin()`). Seed `true` = today's behaviour. Manual, replayable. No ledger, quote, settlement or badge impact; existing Supporter badges stay visible when OFF.
- [x] Ko-fi URL stays in code (`src/lib/support.ts`); the switch only controls visibility of the top-bar "Support" link, the /guide note ("Donations are paused" when OFF) and the landing footer link. Fail-closed: a read error hides the link. `/supporter-terms` stays reachable.
- [x] Cache: `["site-settings"]` staleTime 10 min, no focus/reconnect refetch, no polling; the landing page seeds it from the route loader. A change reaches open tabs within 10 minutes or on reload.
- [x] Admin panel regrouped: 8 groups (Economy & markets, Fleet & maintenance, Missions & events, Airports & FBO, Flight ops & ACARS, Reputation & competition, Players & moderation, Site & system), sub-sections, "Find a setting" search, section in the URL (`/admin?s=airlift`). Registry `src/lib/admin-sections.ts` (`keySection`), test `admin-sections.test.ts` pins all 409 PROD keys to a section; unmatched keys show under Site & system → Unassigned.
- [x] Admin cache: saves invalidate only `["admin-data"]` (was the whole app cache); `adminDataQuery.staleTime` 0 → 5 min.
- [ ] Later: keyset pagination of `admin_players` (all players are fetched at once).

## CR-89 — Header logo and wide-screen layout
- [x] Removed the floating raster poster (`public/smoothsky-aurora-logo.png`, 1.8 MB, shown only ≥1840 px but downloaded by everyone) from `AppShell.tsx`; asset files deleted.
- [x] New route-trace mark as inline SVG (`LogoMark` in `Logo.tsx`, theme tokens, no network request) next to the unchanged wordmark; used by AppShell, landing, auth, reset-password and legal pages. New `public/favicon.svg` (+ refreshed `favicon.png`, `favicon.ico`), linked in `__root.tsx`.
- [x] Content width stays 1600 px; header and main widen to 1920 px only from 2200 px window width (`min-[2200px]:max-w-[1920px]`). Frontend only: no SQL, no new queries.

## CR-90 — Beta access requests (request before account, admin approval stays the gate)
- [x] Decisions (Maciek, 2026-12-21): "request before account" (the account is created only after approval; the CR-67 hook stays the only gate), the form ships OFF behind a switch, manual admin invitations are parked behind a second switch (code stays), admin keeps approving to control the inflow, the same flow serves the Live launch. Replaces the CR-67 decision "no public waitlist form". Google sign-in stays hidden (the hook covers OAuth, so enabling it later does not bypass approval).
- [x] Limits found (Maciek's screenshots): Resend Free = 100 e-mails/day and 3 000/month (sent + received); Supabase Auth = 30 e-mails/h, 60 s between e-mails to one user. One approval = 2 e-mails (invitation + account confirmation) -> `daily_approval_cap` 40 on the free plan (about 1 400 approvals a month). A paid Resend plan lifts the cap in /admin without a deploy.
- [x] `docs/sql/0185_cr90_beta_requests.sql` (manual, replayable; requires 0157, 0158, 0182, 0184): `beta_access` + `source`, `email_canonical` (trigger; lower-case, no `+tag`, Gmail dots/googlemail), `sim_platform`, `heard_from`, `ref_slug`, `message`, `ip_hash`, `request_count`, `last_request_at`, `risk_flags`; `beta_disposable_domains` (50 seeded); limits in `beta_settings` (`pending_cap` 2000, `ip_daily_limit` 3, `daily_approval_cap` 40); `site_settings` keys `beta_requests_enabled` (seed false, public) and `beta_admin_invites_enabled` (seed true, admin only) via the `/*CR90:keys*/` CHECK; `site_public_settings` / `admin_set_site_setting` extended.
- [x] `beta_request_submit(...)` — SECURITY DEFINER, GRANT only `service_role`: switch check, validation, advisory lock on the IP hash, per-IP limit (24 h), queue cap, risk flags `CANONICAL_DUP` / `IP_SEEN_30D` / `RECENTLY_DELETED` (CR-86 tombstone), disposable domain -> silent REJECTED. An existing address never changes status (APPROVED / REJECTED never return to PENDING) and always gets the same `ok`, so the form cannot be used to probe addresses. Admin RPCs: `admin_beta_list` (new columns, counters + limits only on the first page, message cut to 200 characters), `admin_beta_signals` (on click), `admin_beta_approve_next` (clean requests, oldest first, daily cap in UTC days, advisory lock), `admin_beta_mark_invited_many`, `admin_beta_setting_set`. Hook text now points to `/request-access` while the form is on. `beta_purge()` + pg_cron `smoothsky-beta-purge` (03:20 daily): IP hash after 30 days, FORM requests PENDING/REJECTED after 180 days; APPROVED is never deleted. Privacy `legal_versions` row 2026-12-21 (editorial, no re-accept).
- [x] Worker: `POST /api/public/beta-request` (`beta-request.server.ts`): JSON only, 6 KB, Turnstile `siteverify` (action `beta_request`, hostname smoothsky.net / www), honeypot + minimum fill time (quiet `ok`, nothing stored), IP stored only as `HMAC-SHA256(ip, BETA_IP_PEPPER)`, one service-role RPC, `Cache-Control: no-store`. Secrets: `TURNSTILE_SECRET_KEY`, `BETA_IP_PEPPER`; build variable `VITE_TURNSTILE_SITE_KEY`.
- [x] Frontend: `/request-access` (`request-access.tsx`, noindex, Turnstile loaded only there, `?ref=` kept), landing button and `/auth` hint while the switch is on (read from the existing `["site-settings"]` query, staleTime 10 min, no new request), `/auth?email=` pre-fills and opens "Create account" (the invitation e-mail links to it), Admin -> Beta access: switches, limits, Requests tab with flags and "Check" (signals on click), "Approve next N" (max 20 per click: one Resend call per address), counters/limits only from the first page, no polling. Privacy Policy and Cookies text updated.
- [x] Local PostgreSQL 16: `tests_local/t90.py` 70/70 (0157 + 0158 + 0184 + 0185 x3, grants anon / authenticated / service_role, no enumeration, status never reverts, IP limit, queue cap, aliases, disposable, tombstone flag, keyset + first-page-only counters, signals, approve-next cap, hook both texts, purge); `tsc --noEmit` clean; vitest 1077/1077 (+ `beta-request.test.ts`); `vite build` OK.
- [x] PROD: read-only check of the current `site_public_settings` / `admin_set_site_setting` / `admin_beta_list` / hook definitions, then 0185; add the Worker secrets; push the files; test with the switch OFF; then ON.
- [x] Cloudflare WAF Rate Limiting rule on `/api/public/beta-request` (belt and braces next to the per-IP limit in SQL).
- [x] Later: `?ref=<slug>` from the Flight Card CTA (CR-87b), double opt-in link if foreign addresses show up, SC-linking suggestions from the sign-up gate (CR-80 follow-up), `restructure_company` starting-capital limit (before a Live launch with open inflow), `admin_players` keyset (CR-88).

## CR-91 — Admin inbox (red bubble in the top bar for items waiting on an admin)
- [x] Request (Maciek, 2026-12-21): an admin should see at a glance that something waits (PIREP review, new account to approve, anything added later) instead of guessing.
- [x] `docs/sql/0186_cr91_admin_attention.sql` (manual, replayable; requires 0146, 0157, 0182, `is_admin()`): `admin_attention()` — SECURITY DEFINER, STABLE, `is_admin()` first, REVOKE anon; returns `[{key,label,section,count}]` (counts only, no personal data), each count capped at 100 via a partial index / queue index. Sources: `pirep_reviews` OPEN, `beta_access` PENDING, `account_deletions` SCHEDULED and due. New source = one UNION ALL block at `/*CR91:sources*/`; label and admin section come from the server, so no frontend change. Read-only: no ledger, flight, quote or settlement impact. Rollback: DROP FUNCTION (frontend shows nothing).
- [x] Frontend: `src/lib/admin-attention.ts` (enabled only for admins, staleTime 5 min, no polling / focus refetch); AppShell red bubble next to ADMIN with a tooltip breakdown; Admin group buttons and section tabs show the per-section count; PIREP review, Beta access and Account deletions actions invalidate `["admin-attention"]`. Works before 0186 is run (RPC error = no bubble).
- [x] PROD: run 0186 in Supabase, then check the bubble. Later: add sources (e.g. support messages) at `/*CR91:sources*/`.


## CR-92 — Deleted accounts disappear from every leaderboard
- [x] Request (Maciek, 2026-12-21): deleted airlines ("Closed airline …") and deleted pilots must not be shown in leaderboards.
- [x] `docs/sql/0187_cr92_leaderboards_hide_removed.sql` (manual, replayable, one transaction; requires 0135, 0140, 0154, 0182): airline hidden = `companies.closed_at IS NOT NULL` (set only by CR-86); pilot hidden = `public.leaderboard_user_hidden(uuid)` (tombstone `account_deletions` DONE, or the `auth.users` identity is missing / soft-deleted; REVOKEd from clients so it is no probe). Anchor patches (`/*CR92:…*/`, no full rewrite of functions patched by CR-47/49/61): `leaderboard_snapshot_refresh` (company + pilot snapshot built without them, ranks continuous), `get_public_leaderboard` (read filter + weekly position snapshot), `get_pilot_leaderboard`, `get_reputation_leaderboard`, `refresh_specialization_leagues` (all-time) and `league_season_refresh` (season, so future trophies too). Triggers `cr92_deletion_done(_upd)` on `account_deletions` -> DONE and `cr92_company_closed` on `companies.closed_at` call `leaderboards_mark_stale()` (snapshot states -> NULL), so the next leaderboard view rebuilds at once instead of after 15 min. No cron, no polling, no new columns or signatures (frontend and types.ts unchanged).
- [x] Not touched: ledger, flights, quotes, settlements, league facts, awarded `league_trophies` and past `leaderboard_weekly_snapshots` (frozen history), Airlift results, Dossier. Rollback block at the end of the file.
- [x] Frontend: Privacy panel text says the deleted airline and pilot leave all leaderboards.
- [x] PROD: run 0187 in Supabase, then the post-check queries; open /leaderboard once.
- [x] Later (egress): `getLeaderboard` still pulls the whole airline board in pages of 1000 and filters/sorts on the client — move to keyset TOP N + own row like the specialization leagues.

## CR-94 — Relay Freight "Lifts from TX", filters and dialogs above maps
- [x] Request (Maciek, 2026-12-21): relay loads do not say which aircraft they are for. Decision: Relay stays its own category (CR-71 P4 stands: no mission pills, no tier limit) and gets an information label instead.
- [x] `docs/sql/0189_cr94_relay_lift_tier.sql` (manual, replayable; requires 0117, 0126, 0155): `relay_lift_tier(kg)` = lowest active catalogue tier with a type able to lift the load (capacity rule of `reserve_coop_leg`), `coop_cargo_contracts.lift_tier`, BEFORE INSERT trigger (all generators), backfill of active contracts only. `get_relay_board(p_tier, p_fits, cursor…)`: same rows as `get_coop_board` + `lift_tier`, both filters in SQL, keyset, counters in the first page. `reserve_coop_leg` / `flight_quote_coop` unchanged. `get_coop_board` is no longer used by the frontend; a new board column must be added to `get_relay_board`.
- [x] Frontend: "Lifts from T5" tag on relay rows and the active leg, tier chips, "Fits my fleet" switch, guide + mission rules text. One cached request per filter (staleTime 10 min), no polling.
- [x] Maps: `.leaflet-container { isolation: isolate }` (all five Leaflet maps) and `isolate` on the RadarMap wrapper (its cards use z-1000), so maps never cover dialogs, menus or tooltips (z-50). The radar-only `z-index: 10000 !important` dialog override is removed.
- [x] Not touched: rates, rewards, escrow, legs, ledger, quotes, settlements, ACARS.
- [x] Local PostgreSQL 16 `t94.py` 34/34 (3x replay, thresholds on the PROD catalogue, row parity with `get_coop_board`, filters, keyset, permissions); `tsc` clean, `coop.test.ts`, `vite build` OK.
- [x] PROD: run 0189 FIRST, then push the frontend.

## CR-95 — Bizjet hubs: usable admin editor, guaranteed hub offers, Biz hub icon
- [x] Request (Maciek, 2026-12-21): the "Mission Bizjet Hubs" admin field shows 30 empty "Size N" boxes, no hub mission is ever seen, hubs should have an icon.
- [x] Findings: `EconomyRow` treated every array as numbers per airport size (30 ICAO codes = 30 blank number fields; the stored list was never changed, the server rejects such a save). Settings stored as an object (all `mission_class_*`) showed one blank number field, and typing a number there replaced the whole object. Switches without their own rule could not be saved. The generator (0177) works, but its 0.3 roll per mission gave about 20 % in a simulation on the real airport map, and nothing marked a hub. The Dispatch route board never uses the hub list. `0177` was missing from the repo and is added.
- [x] `docs/sql/0190_cr95_bizjet_hub_quota.sql` (manual, replayable; requires 0177, 0178): the roll is replaced by a target, `ceil(open target x mission_bizjet_hub_share)` open Bizjet offers to a hub (6 x 0.3 = 2) whenever a hub is in range (`/*CR95:quota*/`); `get_mission_board` returns `origin_biz_hub` / `destination_biz_hub` (`/*CR95:hubs*/`). Existing offers, frozen payouts, quotes, settlements and the ledger are untouched.
- [x] Admin: ICAO list editor (codes checked against the airport catalogue), one labelled field per pill for `mission_class_*`, text and raw JSON editors for the rest (`AdminValueEditors.tsx`); `validateSameShape` on the server keeps the kind of value and the exact keys of an object.
- [x] Biz hub icon (`BizHubIcon.tsx`): /missions, Dashboard board, Dispatch route board with a legend, radar airport card. Dispatch and radar read the already cached economy config: no new query, no polling.
- [x] PROD: run 0190, push the frontend; new hub offers appear as the current Bizjet offers expire (up to 24 h).

## CR-96 — Hub Connections, hub bonus, Special Ops rate for heavy loads
- [x] Request (Maciek, 2026-12-21): developing a hub pays too little. Wanted: +1 % earnings per level, and a daily mission from the developed hub to a hub in another country (contributors first or first come, first served; stopovers allowed for short-range aircraft), with its own section and icon.
- [x] `docs/sql/0191_cr96_hub_connections.sql` (manual, replayable; requires 0117, 0126, 0146, 0151, 0155): `hub_connections`, `hub_dev_bonuses` (server-only). Terms are frozen in `flights.estimate.hub_dev` by a BEFORE INSERT trigger; the money is a separate `HUB_DEV_BONUS` ledger entry after settlement, so quotes, `settle_flight` and fares are unchanged.
- [x] Hub bonus: +1 % of flight revenue per level above L1 at the airline's own open FBO, needs 3 counted flights there in 30 days, once per flight, ACARS only, not for missions, relay or ferry.
- [x] Hub Connection: one route per active L2+ hub per UTC day (cron 03:20 UTC), destination in another country. The player assigns an aircraft parked at the hub and flies NORMAL flights (own PAX / cargo mix from the normal pools), up to 2 stopovers. Premium 25 / 30 / 35 / 40 % (L2–L5) paid on final arrival; replaces the hub bonus. First 12 h for airlines that recently developed the hub. One per player per UTC day, 48 h, late = 50 %, over 24 h late = nothing.
- [x] Exploit guards: detours are scaled by great-circle progress, each stopover must cover 20 % of the remaining distance, only the assigned aircraft counts, a PIREP clawback also takes the bonus back, one claim per account per day.
- [x] Special Ops: loads above `coop_cargo_kg_max` use `special_ops_bulk_sc_per_t_nm` (2.5) with the CR-43 curve instead of 13 SC/t/NM. New ops only; published ops keep their reward.
- [x] Frontend: section on /missions, own icon, radar badge + layer switch, airport card, Dispatch hint, Home base line, admin fields, guide. One cached read (`get_hub_connections`, staleTime 10 min), no polling.
- [x] Local PostgreSQL 16 `t96.py` 70/70 with real dispatch and settlement.
- [x] PROD: run 0191 FIRST, then push the frontend.

## CR-97 — Freelancer career
- [x] Request (Maciek, 2026-12-22): a pilot who does not join an airline should be able to play with a small own business and grow into an airline.
- [x] `docs/sql/0192_cr97_freelancer.sql` (manual, replayable; requires the chain up to 0191): `companies.business_type` ('AIRLINE' / 'FREELANCER'), `freelancer_careers`, RPCs `start_freelancer`, `freelancer_status`, `freelancer_restart`, `convert_to_airline`, guard triggers, `freelancer_*` settings. The player stays `PILOT_ONLY` and can still fly for airlines. One business and one private hangar per account (partial unique indexes replace `companies_user_id_key`).
- [x] Rules: 1 500 SC once per account; one work aircraft T1–T3, rented or leased 1–4 weeks; no purchase, FBO, hiring, stakes, alliances, Relay, Hub Connections or guest MRO; same quote engine; not on airline boards. Conversion at 10 000 SC net and 10 own ACARS flights: starting capital + half of the cash, other half to the pilot wallet; earlier = starting capital only. Freeze = CR-30 vacation, min 3 days, 48 h gap. Fresh start once in 30 days.
- [x] Also fixed in 0192: buying the first private aircraft always failed (INSERT with 5 columns and 4 values); ACARS could attach an owner's client to a crew member's flight; private flight funding did not cover the full fuel uplift.
- [x] Frontend: third path in onboarding (also for existing pilots), dashboard card (goal, conversion, fresh start), limited market / missions / navigation, account freeze and private hangar in the profile, Crew ops for owners of a private aircraft, admin section, guide chapter 06. `freelancer_status` staleTime 5 min, refreshed after a landing, no polling.
- [x] Local PostgreSQL 16 `t97.py` 109/109 (also together with 0193), parallel rentals and conversions included.
- [x] PROD: 0193 and 0192 run on 2026-12-22 (36 functions patched).
- [x] PROD: push the frontend, then switch on `freelancer_enabled` in Admin → Players & moderation → Freelancer career.

## CR-98 — Company balance when another player pays
- [x] Finding (2026-12-22): `company_post` read the balance through `company_balance()`, which returns 0 for anyone but the owner. A payment made by another player (used aircraft sale, stake sale, dividend) therefore replaced the airline's cash instead of adding to it, and stake buyback was refused.
- [x] `docs/sql/0193_cr98_company_post_balance.sql` (manual, replayable, independent of 0192). Past ledger entries are not changed.
- [x] PROD (2026-12-22): Q3 returned no rows (no airline was affected), 0193 run.

## CR-99 — Private aircraft for airline owners
- [x] Request (Maciek, 2026-12-22): every airline owner may have one private aircraft T1–T3 that only they can fly, with its own money.
- [x] `docs/sql/0194_cr99_owner_private_aircraft.sql` (manual, replayable; requires 0192, 0193): `private_hangar`, `buy_private_aircraft`, `sell_private_aircraft`, `private_forfeit`, `private_forfeits` (append-only log), ledger type `OWNER_PRIVATE_FUNDING`, switch `owner_private_enabled` (off).
- [x] Rules: one at a time, new from the catalogue; the company may pay the missing part of the first one only (after consent); profit goes to the pilot wallet, which never funds the company. Sale only to the broker (CR-48 terms, 14-day wait, overdue deductions), not on the player market. The wallet of an airline owner cannot buy stakes. Restructuring and admin reset forfeit the aircraft and the whole wallet; after that the first purchase opens again. Conversion from freelancer takes nothing.
- [x] Pilots and freelancers keep the used market and can also sell their private aircraft to the broker.
- [x] Frontend: hangar panel in the profile (purchase split, broker offer with balance after), exact loss in the restructuring window, admin section, guide chapter 06. `private_hangar` staleTime 5 min, no polling.
- [x] Local PostgreSQL 16 `t99.py` 40/40 with PROD function definitions; `t97.py` 109/109 with the switch off and on.
- [x] PROD: run 0194 FIRST, then push the frontend, then switch on `owner_private_enabled`.

## CR-100 — Scheduled routes (weekly PAX pledge)
- [x] Request (Maciek, 2026-12-22): ambitious airlines can promise a weekly number of passengers on a route pair under their own flight number; a bonus and weekly reputation for keeping the promise. Airlines only (freelancers excluded). Design: `audits/scheduled-routes-warehouse-2026-12-22/RAPORT_trasy_i_magazyn.md` and the design canvas.
- [x] `docs/sql/0195_cr100_scheduled_routes.sql` (manual, replayable; requires 0139 CR-55 reputation, 0146 CR-60 clawback, 0191 CR-96, 0192 CR-97 freelancer guard, 0193 company_post fix, pg_cron): tables `route_pledges`, `route_pledge_weeks`, `route_pledge_flights`; stamp `estimate.route_pledge` at dispatch (frozen, never recalculated); counting on ACARS landing; weekly settlement and payout in `route_pledges_tick` (pg_cron `smoothsky-route-pledges`, hourly at :07); ledger type `ROUTE_PLEDGE_BONUS` with clawback correction; RPCs `route_pledge_create`, `route_pledge_update`, `my_route_pledges`, `company_routes_public`; 16 `route_pledge*` settings, switch `route_pledges_enabled` (off).
- [x] Rules: slots 5 per Main FBO, 3 per Satellite (hub–hub uses the first chosen airport); one route per pair; min 50 NM; start next Monday 00:00 UTC. Met = +stake (0.5 + 0.1 × streak, max 1.0), ≥ 80 % = neutral, below = −stake; ±3 per week per airline. Bonus 10 % × route revenue × min(1, target ÷ carried), paid 48 h after the week, weekly cap 25 000 SC. Freeze from next Monday or this week before the first counted flight; 4 frozen weeks end the route; vacation = frozen when not met. Delete ends after the current week (streak lost, earned points kept). Hub Connection flights count PAX, no route bonus. Weekly delta goes straight to `company_reputation.score`, CR-55 per-flight logic unchanged.
- [x] Frontend: Scheduled routes panel on /bases, Dashboard strip, Debrief line, Dossier "Scheduled network" (no targets), ROUTE tag on the own flight board, admin section, guide chapter 04. `my_route_pledges` staleTime 10 min, refreshed after an own landing, no polling.
- [x] Local PostgreSQL 16 `t100.py` 84/84; tsc clean, vitest 1108/1108.
- [x] PROD (2026-12-22): 0195 run, frontend pushed, first route published (ENVA ⇄ BIAR from 28 Dec).
- [x] Follow-up: the new-route form warns when the pair (either direction) or the flight number is already used.

## CR-101 — Commodity warehouse
- [x] Request (Maciek, 2026-12-22): store boom production at a hub and sell it later to airports that need it. Airlines only. Design and decisions: `audits/scheduled-routes-warehouse-2026-12-22/RAPORT_trasy_i_magazyn.md`, design canvas (warehouse window).
- [x] `docs/sql/0196_cr101_commodity_warehouse.sql` (manual, replayable; requires 0175, 0191, 0192, 0193, pg_cron and the PROD definitions with CR43 markers read on 2026-12-22): tables `warehouse_orders`, `warehouse_lots`, `warehouse_shipments`, `warehouse_shipment_lots`; RPCs `warehouse_order`, `my_warehouses`, `warehouse_destinations`, `warehouse_shipment_quote`, `dispatch_warehouse_shipment`; `warehouse_tick` (pg_cron `smoothsky-warehouse`, every 15 min); ledger type `WAREHOUSE_FACTORY_FEE`; 17 `warehouse_*` settings, switch `warehouse_enabled` (off). Text patches with markers: `flight_quote_cargo` (/*CR101:route*/ → `flight_quote_warehouse`), `dispatch_flight_full` (/*CR101:debit*/), `release_cancelled_mission` (/*CR101:credit*/), `acars_invalidate` (/*CR101:acars*/); guard trigger `a1_warehouse_flight_guard`, status trigger `warehouse_flight_status`.
- [x] Rules: own FBO at airport level L2+ (capacity 2 000 kg × (L − 1)); orders only during an ACTIVE boom at that hub, only its export categories, 3 000 kg per airline per boom, fee 10 % of the base value at 500 NM (sink), up to 6 tranches before the boom ends; shelf life per category (perishables 36 h, pharma 72 h, others 14 days, 0 = not storable), FIFO, expired lots lost. Shipping only to importers of the category; price = cargo rate × category × (1 + max(locked 15 %, live market)), frozen at dispatch; shared cargo pools and the freighter terminal untouched; cancel returns the goods exactly once, landing uses them, ABANDONED loses them; 50 % of the load counts towards a boom at the destination.
- [x] Frontend: Commodity warehouses on /bases (stock, factory deal, destinations, ship dialog with exact price), admin section Economy → Commodity warehouse, guide chapter 05. `my_warehouses` staleTime 10 min, destinations read when the window opens, no polling (manual refresh).
- [x] Local PostgreSQL 16 on the PROD function texts: `t101.py` 62/62 + `t101b.py` 48/48; tsc clean, vitest 1111/1111. UI not run in a browser.
- [x] PROD: run 0196 FIRST, then push the frontend, then switch on `warehouse_enabled`. Weekly warehouse upkeep (canvas) not included.

## CR-104 — "How to start" film on the landing page and in the Pilot's Guide
- [x] Request (Maciek, 2026-12-22): a short film that shows a new pilot the way to the first settled flight. English, plus a version with Polish subtitles (95 s, 1080p, no sound). Remotion source: project files, `film-jak-zaczac/`.
- [x] Hosting: public R2 bucket `smoothsky-media`, folder `onboarding`, custom domain `media.smoothsky.net`. Files are cached by name: the current cut is `-v2`, a new cut is a new `-v3` file plus `VERSION` in `src/lib/how-to-start-video.ts`.
- [x] Frontend: `HowToStartVideo.tsx` on `/` (First flight section) and in guide chapter 01. Only the poster loads with the page, the film after Play. No Supabase reads, no Worker route, no polling.
- [x] PROD: upload both files and connect the domain FIRST, then push the frontend.

## CR-105 — Aircraft side profiles in the market and the fleet
- [x] Request (Maciek, 2026-12-23): own side-view drawings instead of a plain table. Outline only, SmoothSky mark on the fin, no web photos.
- [x] `src/lib/aircraft-art.ts` draws an SVG from a short spec, `src/lib/aircraft-art-types.ts` holds one spec per `aircraft_types.id` (116 types, length and height in metres checked against the FAA Aircraft Characteristics Database and published specifications). A new type needs one more spec; a type without one shows the card without a picture.
- [x] Market: catalogue drawing on grid paper with length and height, dimmed above the player's licence; to-scale line-up above the cards (one type per tier, or the whole chosen tier), a click scrolls to the card. Purchase window: the typed registration appears on the aircraft (buy and rent; a lease assigns it automatically).
- [x] Dashboard fleet: strong filled outline with the registration for every leased, bought or rented aircraft.
- [x] Frontend only: no SQL, no new queries, no polling, no image files. tsc without new errors, vitest 1241/1241, production build passes.
- [x] PROD (2026-12-24): merged (PR #1), production build passed.
- [x] Follow-up (Maciek, 2026-12-24): the same drawings on used market cards; the dashboard fleet card shows a small frameless drawing beside the data, so it keeps its old height. Possible next step: private hangar.
- [x] Shape pass (Maciek, 2026-12-24): King Air 350 and C90, Starship, PC-12, Vision Jet drawn by hand; Falcon S-duct closed; smaller fixes on Saab 340, Mooney, Caravan and Challenger.

## Fix — Weekly roll-up "Revenue / Costs" was empty (Dashboard)
- [x] Request (Maciek, 2026-12-25). Cause: both bars sat in a `<>…</>` fragment; recharts 2.15 (react-is 18) does not recognise React 19 fragments, so it saw no bars and no axis values. Never wrap recharts children in a fragment.
- [x] `CompanyResults.tsx`: bars are direct children of `BarChart`. No SQL, no new queries, no change to the numbers. Checked in Chromium on sample data: Net, Revenue / Costs, Cumulative all draw.

## CR-106 — Compact Dashboard: Routes tab and live events beside the title
- [x] Request (Maciek, 2026-12-25): the Dashboard grew; move the notice board up.
- [x] The Scheduled routes strip (CR-100) is gone. Operational flights has a 4th tab `Routes · n`: flight number, pair, PAX / target bar, zone, routes that need passengers first. The dot on the tab shows the worst zone of the week (red at risk, amber neutral, green met). Footer: time to settlement and a link to Bases. Hidden for freelancers and when the feature is off. The full-size board (Expand) is unchanged.
- [x] `CrisisHeadlines` moved into the page heading, right of "Operations Center": one line per event with a short impact; a click opens the full text. Below 1024 px it sits under the title.
- [x] Notice board 227 px higher at 1600 px width with 3 events (1054 → 827 px). Frontend only: no SQL, no new queries, no polling, same caches.
- [x] PROD: push the frontend files.

## CR-107 — Airport Special Ops tab on /missions
- [x] Request (Maciek, 2026-12-26): the special missions of developed airports were visible on the radar only. Decision: a tab of their own on /missions.
- [x] `docs/sql/0205_cr107_special_ops_board.sql` (manual, replayable; requires 0155, 0189): `get_special_ops_board()` — active ops (<= 60) with their live shipments in the `get_relay_board` row shape, read only. No change to rewards, reservation, legs, escrow, quotes or ledger.
- [x] Frontend: tab `Airport Special Ops (n)` (airlines only, hidden until 0205 is deployed), `SpecialOpsBoard.tsx` reusing the relay rows and the active leg; the radar card links to `?tab=OPS&op=<id>`. One read, staleTime 10 min, refreshed after the player's own relay action or Refresh, no polling.
- [ ] PROD: run 0205, then push the frontend.

## CR-108 — Guided dispatch (switch on /dispatch)
- [x] Request (Maciek, 2026-12-26): testers did not read the 3-step guideline; after 10+ flights one of them still flew with an empty hold.
- [x] `GUIDE` switch replaces the old Quick Guide. ON: the page is dimmed, the part to use is highlighted, a card explains it. 11 steps: aircraft, Route Board (Total Net or per block hour), Ad-hoc, icons, SimBrief (optional), flight number and mode, fuel amount, fuel prices, cargo, result, dispatch + ACARS. Clicks pass through the dimming, so nothing is blocked.
- [x] ON by default for everyone once (new key `smoothsky_dispatch_guide`; the old "hide tips" choice is not carried over), stays ON until switched off, per browser.
- [x] Cargo step shows how much "Auto-load best mix" would add, from the quote already on screen (`cargoAdvice` → `bestPayloadMix`). The planner itself still opens with 0 kg of cargo on passenger aircraft.
- [x] `DispatchGuide.tsx`, `dispatch-guide.ts`; targets are marked with `data-guide="<step>"` in `dispatch.tsx`, `FuelTankPanel.tsx`, `WeightBalancePanel.tsx`. Frontend only: no SQL, no new queries, no polling.
- [x] PROD (2026-12-26): merged (PR #6), production build passed.
- [x] Follow-up (Maciek, 2026-12-26): the fuel step also highlights the minimum-fuel warning and says that unused fuel is not lost.

## CR-109 — "What is SmoothSky" film on the landing page, YouTube channel links
- [x] Request (Maciek, 2026-12-26): link the new film (2:50, English, on the SmoothSky YouTube channel) from the site and link the channel. The CR-104 film stays on R2.
- [x] `IntroVideo.tsx` on `/` under the traffic board, hero button "Watch the film". Own poster in `public/`; the YouTube player (privacy-enhanced mode) loads only after Play. Ids and channel in `src/lib/youtube.ts`, plus schema.org `VideoObject`.
- [x] Channel link: film section, Community card and the legal footer (also inside the game).
- [x] Privacy Policy and Cookies mention YouTube; version `2026-12-26`, editorial, no re-acceptance (`docs/sql/0206_cr109_privacy_youtube.sql`, manual, replayable; requires 0182).
- [x] No Supabase reads, no polling.
- [x] PROD: run 0206, then push the frontend.

## CR-110 — Fuel choice and SimBrief for missions, relay and warehouse shipments
- [x] Request (Maciek, 2026-12-26): missions were dispatched with automatic (mostly minimum) fuel, no prices and no SimBrief. Decision: the /dispatch fuel panel in all three windows: Special Missions, Relay Freight (with Airport Special Ops) and warehouse shipments.
- [x] `MissionFuelPanel.tsx` (reuses `FuelTankPanel` + `SimbriefImport`), `mission-fuel.ts`: slider, Min safe / Comfort / Tanker max, prices at both ends, uplift paid at dispatch, OFP ramp fuel, flight number and route. Route and load are fixed, so an OFP to another airport is refused.
- [x] Egress: moving the slider sends no request in missions and relay. The warehouse window prices again 400 ms after the slider rests, only with market cargo on (fuel takes its place). No polling. A mission dispatch no longer refetches every cached query, only the missions and the fleet.
- [x] `docs/sql/0207_cr110_mission_fuel_choice.sql` (manual, replayable; requires 0057, 0076, 0117, 0127, 0203): `coop_sector_preview` returns tank / fuel_market / weight_budget and uses the ownership terms; new `dispatch_coop_sector_fueled`; `warehouse_load_quote` returns the tank data. Special Missions need no SQL.
- [x] Fixed: relay weight ignored fuel already in the tanks, so a full aircraft could take a load above MTOW. New quotes and dispatches only; frozen quotes and flights in progress untouched.
- [x] Local PostgreSQL 16: 20/20 (3x replay; limits, funds, airport stock, owner checks, rental, retrofit). Browser check of all three windows with test data.
- [x] Not included: Crew pilots still fly with automatic fuel (the airline owner pays), a separate decision.
- [x] PROD (2026-12-26): 0207 run by Maciek, checks as expected; frontend merged to main.

## CR-111 — Discord as a stated condition of the beta (invitation e-mail, request form)
- [x] Request (Maciek, 2026-12-26): an approved tester created an account but never joined Discord and had no ACARS. The invitation mentioned Discord only under "Questions?" and did not mention ACARS.
- [x] `beta-mail.server.ts`: new subject and text; Discord is required and is step 1, English on Discord and a request for feedback, then the account, a server nickname matching the callsign or airline name, ACARS (from Discord) and the ACARS key. `/request-access`: "Discord is required" box with the link, a mandatory checkbox, a reminder after sending, and a note that repeating a request does not move it up the list.
- [x] Declaration only: the site does not check Discord membership. No SQL, no new data stored, no new requests.
- [x] PROD: push the files; paste the new "Confirm sign up" template in Supabase.

## CR-112 — Captcha on sign-in, sign-up and password reset
- [x] Reason (2026-12-26): "Forgot your password?" had no bot check, so one person could use up the daily 100 e-mails of the free Resend plan (Supabase allows 30 e-mails/h) and block invitations for everyone.
- [x] `/auth`: one Turnstile widget (same site key as `/request-access`), token passed as `captchaToken`; Supabase Auth verifies it. A token is single-use, so the widget is renewed after an error or a reset. `auth-captcha.ts` + tests. Privacy Policy and Cookies wording updated.
- [x] ACARS is not affected (own key, no Supabase sign-in). No SQL, no polling.
- [x] PROD, in this order: push the files, check that sign-in works, only then switch on CAPTCHA protection in Supabase (Turnstile secret key). Rollback: switch it off in Supabase.

## CR-113 — Beta requests: Discord name, approval only for people who talk to us
- [x] Decision (Maciek, 2026-12-26): a request is approved only if the person joined Discord and said something there. The admin checks this by hand; the site cannot verify it.
- [x] `docs/sql/0208_cr113_beta_discord_name.sql` (manual, replayable; requires 0185): `beta_access.discord_name`, `beta_request_submit(..., p_discord)` (old signature dropped), flag `DISCORD_DUP`, `admin_beta_list` returns the name, privacy version `2026-12-27` (editorial).
- [x] `/request-access`: the rule is stated up front, required "Your Discord name"; Admin -> Beta access shows it under the e-mail. No new requests, no polling.
- [x] PROD: run 0208, then push the frontend.

## CR-115 — Closing an airline and going back to freelancing
- [x] Request (Maciek, 2026-12-27): an airline owner who wants to be a freelancer or fly for others needs a way back that is neither broken nor a money exploit. Decision: half of the profit now, the rest frozen.
- [x] `docs/sql/0210_cr115_airline_exit.sql` (manual, replayable; requires 0174/0175, 0192, 0194–0196, 0207). The same company flips AIRLINE -> FREELANCER (no second company, no new airline grant). `airline_exit_quote()` = the real run rolled back; `airline_exit(ICAO)`.
- [x] Money: fleet returned (broker price / lease termination rules / rental deposit), stakes paid pct x cash, starting capital back to the system, wallet = min(50% of profit, 350 000) minus company money spent on a private aircraft, rest frozen (`freelancer_careers.frozen_sc`), 1 500 to the freelancer. Account not eligible for SC flow: whole profit frozen. Debt: written off, wallet and private aircraft forfeited.
- [x] Blocks: active flight, account freeze, aircraft that cannot be sold/returned (14-day cooldown), alliance lead with members, open flagged PIREP review, 90 days after a return. Return after 30 days at the full threshold only; no stake purchases for 90 days.
- [x] UI: `CloseAirline.tsx` on /profile (read only when opened, no polling), FreelancerCard shows frozen money and return date, guide chapter 06, ledger label, admin section keys `airline_exit_*`.
- [x] PROD: run 0210, push the files, test on a test account, then switch on `airline_exit_enabled`.

## CR-116 — More mission variety and Local Ops for higher tiers
- [x] Request (Maciek, 2026-12-27): the same missions kept coming back. Decision: more templates, jobs fitting the pilot's aircraft, extended to higher tiers (replaces the CR-71 "Local Ops stay small" rule).
- [x] `docs/sql/0211_cr116_local_ops_variety.sql` (manual, replayable; requires 0132, 0151, 0163, 0177): `local_ops_templates.aircraft_class`; 32 new templates (48 total: T1 7, T2-T3 4, Bizjet T4 8, Regional T5 13); `local_ops_spawn` picks only templates the pilot's last ACARS aircraft can fly and clamps PAX / kg / distance to it (T6/T7 keep the old small-job behaviour); never-used templates first; `local_ops_region_days` 3 -> 7. T4/T5 pay like world missions of the same class. Caps and expiry unchanged.
- [x] Frontend: `lib/mission-flavour.ts` gives world missions a title and story (display only, from the mission id, no query); used on /missions and the Community Board.
- [x] PROD: run 0211, push the files.

## CR-117 — Admin: deleted accounts apart, account type filters
- [x] Request (Maciek, 2026-12-27): deleted accounts clutter Users & companies; filters for freelancers, airlines and contract pilots.
- [x] `docs/sql/0212_cr117_admin_players_page.sql` (manual, replayable; requires 0182, 0192): read-only `admin_players_page` with Active / Deleted, account type, search, counts and keyset pages of 50. Contract pilot = Pilot Only career without an own company (a private hangar does not count). Deleted = same rule as the leaderboards (0187).
- [x] `AdminPlayers.tsx`, `admin-players.functions.ts`: Active / Deleted buttons, type filters, Type column, "Flies for", scheduled deletion date. Deleted rows have no Reset or Delete; only an unfinished sign-in deletion can be finished.
- [x] Egress: the whole player list is no longer read on every admin visit and save, only 50 rows when the section is open. `staleTime` 5 min, no polling. `admin_players()` and `admin_company_supporters()` stay in the database but are unused.
- [x] PROD: run 0212, then push the frontend.

## CR-118 — Admin: activation funnel (beta analytics, stage 1)
- [x] Request (Maciek, 2026-12-27): light activity analytics for the beta. Decision: stage 1 = funnel from existing data; stage 2 (time per tab, key actions) is not built and needs the player's consent first, as promised on /cookies.
- [x] `docs/sql/0213_cr118_admin_activation_funnel.sql` (manual, replayable; requires 0128, 0157, 0182, 0192): read-only `admin_activation_funnel()`: registered -> career -> first dispatch -> ACARS connected -> 1st -> 2nd PIREP for accounts from the last 7 / 30 days and all time, medians since sign-up, approved beta e-mails without an account. Counts only; deleted accounts and admins left out.
- [x] `AdminActivationFunnel.tsx`, `admin-funnel.ts`, `admin-funnel.functions.ts`; Admin -> Players & moderation -> Activation funnel.
- [x] Egress: one small reply for all periods, only when the section is open, `staleTime` 15 min, no polling. No new table, trigger, cron or write.
- [x] PROD: run 0213, then push the frontend.

## CR-120 — ACARS printer on the Dashboard (daily report about other airlines at my bases)
- [x] Request (Maciek, 2026-12-27): a small cockpit printer under the notice board; paper hangs from it until the report of the previous UTC day is torn off.
- [x] `docs/sql/0214_cr120_acars_daily_report.sql` (manual, replayable; requires 0115, 0117, 0130): ONE read-only function `acars_daily_report(p_company)`: home base + open FBOs (<= 3), COMPLETED flights of other owners by settlement time. Per airline: ARR / DEP, relay cargo handed off or delivered, and uplift of at least 10 % of a pool's capacity (fuel type, belly cargo, freighter) from the frozen estimate. Max 5 lines per airport and section.
- [x] Privacy as in 0130: airline name / code and daily totals only; private aircraft of other players are one PRIVATE line. Nothing about flight numbers, routes, aircraft or money.
- [x] Egress: one RPC per airline, browser and UTC day (reply kept in `localStorage`, also survives a reload), `staleTime` Infinity, no polling, no timer, not in `dashboardRefreshKeys`. "Torn off" is stored only in `localStorage` by report date; no database write.
- [x] Frontend: `AcarsPrinter.tsx`, `acars-daily-report.ts` (+ test), `dashboard.tsx`, `guide.tsx`. No rival traffic = `OWN TRAFFIC: n FLIGHTS`; 0 / 0 = no paper. Hidden for freelancers. Works (idle) before 0214.
- [x] PROD (2026-12-27): 0214 run by Maciek; frontend merged to main.

## CR-122 — Maintenance: defect tag, readable check counters, slower reliability wear
- [x] Finding (2026-12-27, LN-VAF, confirmed on PROD): counters were correct (A 8.61 FH since the A-check of 12/23, C = D = 86.42 FH). The "CHECK DUE · 91.4 FH left" tag came from a MINOR_DEFECT (reliability 46.69 %) shown as an A-check. Old wear (0.2 / 0.8 / 1.8 / 3 points per FH) took an aircraft without hard landings below 50 % after ~87 FH, while the C-check is due at 600 FH.
- [x] Frontend: `maintenanceDue` returns `reason` CHECK / DEFECT; tag "MRO · DEFECT", "Minor defect · reliability x%", popover with reliability after A / Mechanic / C; fleet card "Flown since check: A 8.6/100 · C 86.4/600 · D 86.4/2400 FH"; check dialog shows reliability now -> after. Intervals from the cached ["economy"]; no new request, no polling.
- [x] `docs/sql/0215_cr122_maintenance_wear.sql` (manual, replayable; requires 0090; replaying 0090 requires 0215 again): wear 0.06 / 0.10 / 0.15 / 0.25 in `maintenance_wear_*` (Admin -> Maintenance & MRO). A landing of 300-600 fpm (graded NORMAL) no longer costs 1 point; above 600 (-5) and 900 fpm (-15, AOG), check prices, intervals and grounding unchanged.
- [x] `docs/sql/0215b_cr122_reliability_refresh.sql` (manual, once, after 0215): replays each aircraft's flights and checks with the new wear, only raises reliability, clears defects caused by wear; previous values in `mx_wear_refresh_cr122`. No refunds, ledger and counters untouched.
- [x] PROD (2026-12-27): 0215 and 0215b run by Maciek (LN-VAF 46.69 -> 99.48 %, OPERATIONAL).
- [x] PROD: push the frontend.

## CR-123 — Bases: weekly upkeep on the base card includes the airport size multiplier
- [x] Finding (2026-12-27): the card on /bases showed `fob_main_upkeep` / `fob_satellite_upkeep` without `fob_size_multipliers`, while `fob_weekly_cost` (0051) charges them scaled: a Main FBO without modules at T4 showed 250 SC and cost 312.50 SC, at T7 250 and 750 SC. The "Open an FBO" form was already right.
- [x] Frontend only: `fboWeeklyUpkeep` in `bases-rules.ts` (+ test), used by `bases.tsx`. Base part scaled, modules flat, commercial tier as before. No SQL, no new query, charges unchanged.
- [x] PROD: push the frontend.

## CR-124 — Lessor hull insurance visible and counted everywhere
- [x] Finding (2026-12-28, FJO1001 BIAR-ENVA, LN-ODA leased): briefing and debrief lines were 271.30 SC above the result, exactly 4 % of revenue. The charge (CR-48, `LEASE_INSURANCE`) is correct; the line was missing in `FlightBriefing` and `FlightDebrief`.
- [x] Finding: `payloadPlanning` recomputed the Dispatch margin without the insurance, so the right panel showed a leased flight about 4 % of revenue too high (the Route Board and the server quote were right).
- [x] Frontend: insurance line in briefing, debrief and mission quote; in Dispatch it follows the sliders and is part of the margin. No new query, no cache change.
- [x] `docs/sql/0216_cr124_divert_lease_insurance.sql` (manual, replayable; requires 0064, 0127): the continuation quote after a divert subtracts the insurance too. Before, `settlement.net` and the contract pilot commission were too high on leased aircraft; company cash was right. Settled flights and frozen quotes unchanged.
- [x] PROD: run 0216, push the frontend.

## CR-125 — Pilot's Guide: diversion explained for owned, leased and Spot Rental aircraft
- [x] Trigger (Maciek, 2026-12-29): a player asked whether rentals can divert; the guide had one sentence. The mechanic (0064, 0066, 0076, 0087, 0134) already covers all three.
- [x] Frontend only: section "Diverting to another airport" in chapter 01 of `guide.tsx`, pointer in the Spot Rental bullet. Static text, no economy numbers, no SQL, no query.
- [x] The maintenance finding made here is fixed in CR-126.
- [x] PROD: push the frontend.

## CR-126 — A landing at a divert alternate counts for maintenance
- [x] Finding (2026-12-29): `apply_flight_maintenance` ran only on COMPLETED with the last leg. A hard landing at the alternate caused no wear / defect / AOG, no rental surcharge or forfeit, and the leg's hours missed the A / C / D counters.
- [x] `docs/sql/0217_cr126_divert_leg_maintenance.sql` (manual, replayable; requires 0064, 0090, 0091, 0215; replaying 0090 requires 0091, 0215 and 0217 again): second trigger on a new divert leg; leg hours = longer of reported time and distance / cruise; ledger keys per leg; deposit forfeited once per flight. Not retroactive, frozen quotes and ledger rows untouched. No frontend change needed beyond one guide line.
- [x] Local PostgreSQL 16 with stubbed tables and the repo function text: owned / leased damage and hours, cancelled continuation adds nothing, completion adds only its own leg, rental surcharges and single forfeit, replay safe. Not run against PROD.
- [x] Decision (Maciek, 2026-12-29): the contract on hold may be finished with an AOG aircraft; repair before the next new flight.
- [x] PROD: run 0217, push the frontend.

## CR-127 — BAe 146 / Avro RJ family completed (146-100, 146-300, RJ70, RJ100, three QT freighters)
- [x] Request (Maciek, 2026-12-29): the remaining study-level 146 / RJ variants beside the existing 146-200 and RJ85 (Just Flight 146 Professional and RJ Professional). Left out: 146-200QC and the RAF CC.2 / C.3.
- [x] `docs/sql/0218_cr127_bae146_avro_rj.sql` (manual, replayable; requires 0127, 0150, 0164): 7 rows in `aircraft_types`, all T5: B461, B463, RJ70, RJ1H, B462F, B463F, RJ1HF. B462 and RJ85 unchanged. Price = 260 weeks, deposit = 2 weeks. No load moves to a lower tier (B732C already lifts more in T5).
- [x] `src/lib/aircraft-art-types.ts`: one shared layout, real lengths 26.2 / 28.6 / 31.0 m, height 8.6 m; fin, wing and engines keep their size, only the fuselage grows ahead of and behind the wing. QT: no windows, freight door aft of the wing. B462 and RJ85 drawings unchanged.
- [x] PROD: run 0218, push the files.

## CR-128 — Connecting passengers (hub transfer traffic)
- [x] Request (Maciek, 2026-12-29): passengers landing at a hub create demand to the player's other hubs, alliance hubs and other airlines' hubs. Transfer traffic, multiplayer contact, a reason to open hubs.
- [x] `docs/sql/0219_cr128_connecting_passengers.sql` (manual, replayable, rollback notes in the header): part of the passengers an ACARS flight leaves in a hub's pool get a destination and 48 h to depart; an ordinary dispatch on that pair boards them, earliest deadline first, at the normal fare. Labels only: quotes, pools, `settle_flight` and the ledger are unchanged. Cron `smoothsky-connections` every 6 h.
- [x] Split 60 % own hubs and Scheduled Routes, 25 % alliance, 15 % other airlines (at most 2 per hub). While alliances are off, their 25 % goes to other airlines.
- [x] Hub satisfaction 50-100 over 14 days; weekly average from 70 gives +0.25 reputation, from 85 gives +0.5, inside the 3-point weekly cap shared with Scheduled Routes.
- [x] UI: dashboard Network tab (Passengers / Routes), home base, airport card, Dispatch, flight debrief, daily ACARS report, admin section, Pilot's Guide. No polling. All hidden while the switch is off.
- [x] PROD: run 0219, push the files, then `connections_enabled = true` in `economy_config` (default false).

## CR-129 — Flight details from Transaction history
- [x] Request (Maciek, 2026-12-29): the arrival message on the dashboard is gone on a later visit, so the flight summary had to be looked up in the Logbook.
- [x] `TransactionHistoryPanel.tsx`: neighbouring entries of one flight form a block with a stronger separator; the newest entry of a settled flight has a Details button that opens the existing Flight Debrief. Same in the Show more window.
- [x] `transactionRowLayout` (`src/lib/transaction-history.ts`): works on the loaded page only. No button for flights with only fuel, airport fee or rental damage entries (not settled yet, diverted or cancelled).
- [x] No SQL, no new list query, no polling: the debrief is read on click and cached for the session.
- [x] PROD: push the files.

## CR-130 — Search engine metadata and link preview
- [x] Request (Maciek, 2026-12-29): other products use similar names, and our own metadata contradicted itself ("Aviation Business Platform", "Career & Community Mod", "Persistent Aviation World").
- [x] `src/lib/seo.ts` (new): one source for the landing title, description, preview image and schema.org data (WebSite, Organization with YouTube and Discord, SoftwareApplication: free, Windows and macOS). No ratings in the data: we have no public user reviews.
- [x] `index.tsx`: new title and description, first `og:image` (`public/og-cover.jpg`, 1200x630), canonical with the trailing slash like the sitemap and `og:url`, first hero sentence names the simulators. `__root.tsx`: default texts match, one icon list.
- [x] `noindex` for everything behind the login (`_authenticated/route.tsx`) and for `/reset-password`. `robots.txt` no longer blocks `/auth`, `/admin` and `/reset-password`: a blocked page cannot show its `noindex` to Google.
- [x] `sitemap.xml`: the four legal pages added. README names the game and links the site.
- [x] PROD: push the files, then request indexing of `/` in Search Console and submit the sitemap.

## CR-131 — Lease terms 1-2-3-4-10-26 weeks, fair early exit, buyout at any time
- [x] Request (Maciek, 2026-12-29): discounts stopped at 4 weeks while contracts could run 52 weeks. Decision: longest term 26 weeks (52 would lock the price list for a real year and loses to buying, which breaks even after about 18-30 weeks).
- [x] `docs/sql/0220_cr131_lease_terms.sql` (manual, replayable; requires 0101, 0111, 0127, 0138; markers `/*CR131:*/`): grid 0 / 5 / 7 / 9 / 12 / 16 %, only these terms are accepted by `sign_lease` and renewal. `lease_contracts.term_discount` freezes the discount at signing.
- [x] Early termination = 25 % of the deposit as before + discount correction to the full weeks kept, never above the rest of the deposit; posted as a second `LEASE_TERMINATION_FEE` entry. Closes "sign long, leave early".
- [x] Buyout during the contract: same quote, no fee, no correction. `company_daily_results` stops the lease cost on the buyout day.
- [x] Running leases untouched: frozen rate, no correction (`term_discount` is NULL); new grid from the next renewal. Freelancers stay at 1-4 weeks.
- [x] UI: `LeaseTermPicker.tsx` on the market and at renewal; buyout quote in aircraft details is read on click; Pilot's Guide.
- [x] PROD: run 0220 first, then push the files.

## CR-132 — Alliances open for everyone
- [x] Request (Maciek, 2026-12-30): launch is within a week, so alliances (CR-81 / CR-81b, SQL 0174 and 0175 already on PROD) open now.
- [x] `ALLIANCES_NAV_PUBLIC = true` (menu link for every airline), Pilot's Guide chapter 05: new Alliances section. No new query, no polling.
- [x] PROD: push the files, then `UPDATE economy_config SET value = 'true' WHERE key = 'alliances_enabled';`. Turning it off again: the same with `'false'`.

## CR-133 — Dashboard: Home base card keeps its height
- [x] Request (Maciek, 2026-12-30): since CR-128 every Satellite FBO added about 6 lines, so the whole top row of the Dashboard grew with each hub.
- [x] `HomeBasePanel.tsx`: satellites are always two one-line rows (ICAO, L, development bar, waiting passengers, "closing"). **Show details** opens the full bars in a panel over the content below; it closes with Hide, Esc or a click outside. No data removed.
- [x] No SQL, no new query, no polling: the rows and the panel read the caches the card already had.
- [x] `ConnectingPassengers.tsx`: the same passenger icon next to "Connecting passengers waiting" at the home base and in the panel.
- [x] Pilot's Guide: one sentence about Show details.
- [x] PROD: push the files.

## CR-134 — Fuel visible in the flight settlement
- [x] Request (Maciek, 2026-12-30): a warehouse flight (FJO1001, LN-SVQ, ENVA → BIAR) showed "Fuel 0 SC" in the debrief and no fuel among the settlement entries.
- [x] Cause: display, for every owned or leased aircraft, not only warehouse loads. Fuel is bought and posted at dispatch (`reserve_dispatch_fuel`), so the settlement posts none and the debrief showed 0.
- [x] `FlightDebrief.tsx`, `flight-debrief.ts`: the fuel line is the value of the fuel burned (the lines now add up to the margin), with the gallons and SC paid before departure below it. Two or more diverts: no purchase total, the ones in between are not stored.
- [x] `ledger-format.ts`, `TransactionHistoryPanel.tsx`: "Fuel (paid at dispatch)" and "Fuel (added before take-off)" instead of "Fuel". Pilot's Guide: one sentence.
- [x] No SQL, no new query, no polling. Settlement, frozen quotes and ledger untouched.
- [x] PROD check (2026-12-30): FJO1001 left with 3,235 gal in the tanks, bought 0 gal, burned 1,186.1 gal. No charge was due and none is missing.
- [x] PROD: push the files.

## CR-135 — Delivery fuel 50 % → 5 % of the tank
- [x] Request (Maciek, 2026-12-30): FJO1001 flew on fuel nobody paid for; find out where it came from. PROD: LN-SVQ was leased 5 minutes before dispatch and delivered with half a tank (3,235 of 6,470 gal).
- [x] Exploit: lease, burn the free fuel, return, repeat. On PROD the free fuel was worth more than a week of rent for 31 of 122 types (GL6T 3.4 weeks), while early termination costs 25 % of the deposit, half a week.
- [x] Spot rentals are clean: every rental starts with an empty tank and the tank is cleared after the flight.
- [x] `docs/sql/0221_cr135_delivery_fuel.sql` (manual, replayable): `initial_fuel_capacity_pct` = 0.05, at most 0.34 of a week for any type. New deliveries only; fuel already in tanks stays.
- [x] PROD (2026-12-30): 0221 run by Maciek, value 0.05 confirmed.

## CR-136 — Connections of every airline on the departures board
- [x] Request (Maciek, 2026-12-30): show connecting passengers of all hubs in one place, so players find them without opening airports on the map one by one. Decisions: the hub gets full satisfaction credit whoever flies them, no 24 h head start for the owner, show how many people can fill the aircraft.
- [x] `docs/sql/0222_cr136_connections_board.sql` (manual, replayable, rollback notes in the header; requires 0219): `connections_world()` (pairs of all airlines, 50 a page by deadline, keyset), `company_connections_flown()`, `connections_foreign_credit` 0.5 to 1, one partial index for live groups. `connections_tick()` keeps the dossier counter when groups older than 60 days are deleted.
- [x] Quotes, pools, `settle_flight` and the ledger are unchanged. The carrier gets no SC and no reputation, only the counter in the dossier.
- [x] `WorldConnectionsBoard.tsx`: tab "Connections" in the full-size departures board, also reached with Expand from the Network tab. Local PAX = min(pool at the origin, free space at the destination) x demand factor, an estimate; the filter "Your aircraft here" uses the cached fleet.
- [x] Egress: read only when the tab is opened, 10-minute cache, no polling, manual refresh at most every 30 s. The Global view does not poll behind this tab.
- [x] Pilot's Guide: Connections tab, full credit. The Network tab stays as it was.
- [x] PROD: run 0222 first, then push the files.

## CR-137 — Lancair Legacy RG550 (T1)
- [x] Request (Maciek, 2026-12-31): the A2A Accu-Sim Legacy as a small private aircraft for one passenger and VFR trips.
- [x] `docs/sql/0223_cr137_lancair_legacy.sql` (manual, replayable): `LEG2`, T1, 1 PAX, 40 kg, 800 NM, 220 kt, 14 gph, 64 gal 100LL, 1,400 ft paved, 45,000 SC, 240 SC a week. Fuel burn and range are planning values below the factory maximum.
- [x] Price sits between the two-seaters (C152, DV20) and the Comanche, in the usual T1 ratio of price to weekly rent. No mission, quote or ledger function changed.
- [x] `aircraft-art-types.ts`: side profile (height estimated).
- [x] PROD (2026-12-31): 0223 run by Maciek.
- [x] PROD: push the files (together with CR-138).

## CR-138 — The owner's private aircraft flies for the airline
- [x] Request (Maciek, 2026-12-31): the company buys the owner a private aircraft and the owner flies normal missions with it. An owner with an empty private account could not start: CR-99 took the flight costs from that account.
- [x] `docs/sql/0224_cr138_private_aircraft_in_airline.sql` (manual, replayable; requires 0194, 0210): the aircraft stands in the airline's fleet with `fleet_aircraft.private_owner`. Dispatch, missions, cancellation, diverts and maintenance are the normal airline paths, so the company pays the costs and earns the revenue. No separate settlement code.
- [x] Still private: only the owner flies it, outside the lease limit and the company value (ranking, stake price), sold only to the broker and only to the private account. Restructuring and admin reset forfeit it with no refund for the company, also with the CR-99 switch off. Closing the airline returns it to the owner's hangar, a later conversion brings it back.
- [x] Aircraft bought earlier move over without any payment; purchase date, hours and name stay. One in flight moves on the next run of the file.
- [x] Its flights now count as airline flights (reputation, leagues). Pilots without an airline and freelancers: unchanged, their wallet pays and earns.
- [x] Frontend: texts in the hangar, Crew ops and guide, "Private" tag in the fleet, no company sale button. One cached read (5 min), no polling.
- [x] Local PostgreSQL 16: `t138.py` 30/30, `tb.py` (earlier purchases), `t115.py` 70/70.
- [x] Later: how to use the private account for the next aircraft.
- [x] PROD: run 0224 first, then push the files.

## CR-139 — Films in the Pilot's Guide
- [x] Request (Maciek, 2026-12-31): put the published guide films into the Pilot's Guide.
- [x] Eight films from YouTube in chapters 03 (maintenance), 04 (first base, hub connections, connecting passengers, where to fly) and 05 (missions, warehouse, alliances). List: `src/lib/guide-films.ts`, component `GuideFilms.tsx`, posters `public/guide-films/`.
- [x] Nothing is requested from YouTube before Play (privacy-enhanced player). Privacy and Cookies texts mention the guide films. No SQL, no new reads.
- [x] PROD: push the files. "Missions" and "Where to fly" play only once they are public on YouTube.

## CR-140 — Open launch: "Join SmoothSky", accounts still approved by hand
- [x] Request (Maciek, 2026-12-31): open on Saturday, 2 January 2027. No "Request beta access" button, launch texts instead of beta texts, Discord required, Discord name stays in the form. Accounts are still added by the admin, up to 40 a day.
- [x] One label, `JOIN_LABEL` in `src/lib/beta-request.ts`: landing button (replaces "Enter Flight Deck" for signed-out visitors), form title and submit button, `/auth`, public flight card. Existing players use "Sign in" in the header.
- [x] `/auth` is sign-in only while the join form is on. "Create account" opens from the invitation e-mail (`?email=`), from `?create=true` or from the small "Got your invitation?" link, so a new player does not fill in a form that would be refused.
- [x] Texts without "beta": invitation e-mail, `/request-access` (queue and small groups), `/auth`, flight card, admin headings, guide (Beta Season in the past tense), Privacy Policy (version 2027-01-02, editorial, no new acceptance). Terms keep "in development (beta)".
- [x] ACARS download is easier to find: link in guide step "Connect SmoothSky ACARS" with a note on the unsigned app, button "Get ACARS on Discord" in the profile card.
- [x] `docs/sql/0225_cr140_open_launch.sql` (manual, replayable; requires 0182, 0185, 0208): refusal text of the sign-up hook, privacy version row. Stops with an error if `open_signups` is true. Access logic, limits, ledger, flights and quotes unchanged.
- [x] Two type errors in `CommodityWarehouse.tsx` fixed. Missing migration files added to `docs/sql`: 0174, 0175, 0197 to 0201, 0209 (already run on PROD, not to be run again).
- [x] PROD: run 0225, push the files, paste the "Confirm sign up" template in Supabase.
- [x] PROD on Saturday: "Close Beta Season" in /admin → Seasons, then approve the first group.

## CR-141 — Inactive accounts, abuse and airline codes
- [x] Request (Maciek, 2026-12-31): ghost accounts block airline codes; delete after 6 months without use. Exploiters, saboteurs and people who disrupt Discord can be removed at once.
- [x] Finding: `companies.icao_code` is unique and account deletion (CR-86) kept the code on the closed airline for good.
- [x] `docs/sql/0226_cr141_release_airline_code.sql` (manual, replayable; requires 0182, 0225): closing a company by account deletion frees its three-letter code (placeholder `X` + 8 hex); same for airlines closed earlier. Ledger, flights and flight numbers unchanged. Airlines closed by CR-115 keep their code, because the owner can return.
- [x] Terms and Privacy 2027-01-02: 6 months without use, 30-day e-mail notice, Discord conduct, immediate termination for serious abuse. Existing players see the acceptance dialog; for them the changes apply from 17 January 2027.
- [x] Immediate deletion exists already: Admin → Users & companies → Delete (blocked while a flight is active). A new request from the same e-mail gets the flag `RECENTLY_DELETED` for 12 months.
- [x] PROD: run 0226 after 0225, before the files.
- [x] Before June 2027: list of accounts not used for 6 months (last session, last flight), 30-day notice e-mail, deletion from /admin after the notice.

## CR-142 — Airline codes of 3 or 4 letters, name filter
- [x] Request (Maciek, 2026-12-31): more airline codes; no vulgar names or codes. Decision: refuse the name when it is typed (Polish and English), no automatic account deletion.
- [x] `docs/sql/0227_cr142_airline_code_4_letters_name_filter.sql` (manual, replayable; requires 0174, 0192, 0226): 3 or 4 letters in `create_company`, `convert_to_airline`, `is_company_code_available`. A 4-letter code cannot be the ICAO code of an airport. Existing codes, flights and flight numbers unchanged.
- [x] `blocked_terms` (server only) and `name_blocked()`: word by word, so "Scunthorpe" or "Sushi Tours" pass; also spaced letters, repeated letters and digits for letters. Checked only when a name changes: airline, code, callsign, alliance, aircraft name.
- [x] Departures boards already show 8 characters; 4 letters + 4 digits fit without a layout change. ACARS and Discord only display the number.
- [x] PROD: run 0227 after 0226, before the files.

## CR-143 — Way back to the career choice
- [x] Finding (Maciek, 2027-01-01): a new account that leaves `/onboarding` before choosing a career sees no clear way back.
- [x] `AppShell.tsx`: bar "One step left: choose your career" with a button on every page except `/onboarding` and `/profile`, until a career is chosen. `/profile`: "Choose career" is the highlighted button; the ACARS download is highlighted only after the choice. No SQL; reads the shared `career` cache (15 min) and only for accounts without a company. Airline owners, freelancers and pilots see no change.
- [x] PROD: push the files.

## CR-144 — "Last active" in the admin player list
- [x] Request (Maciek, 2027-01-01): see when each player was last active, from data we already have.
- [x] `docs/sql/0228_cr144_admin_last_active.sql` (manual, replayable; requires 0212): `admin_players_page` returns the last game action (own dispatch, ACARS client, paid company decision) and the last activity (that action or the last session refresh, about 1 h accurate). Works for past data. No new table, column, trigger, cron or write.
- [x] Automatic ledger entries (rent, upkeep, concessions, dividends, refunds) and flights by hired pilots do not count, so an abandoned airline does not look active.
- [x] Admin → Users & companies: column "Last active", order "Newest accounts / Recently active / Longest inactive". Still 50 rows per read, 5-minute cache, no polling.
- [x] "Last active" matches the Terms ("sign in, use SmoothSky or fly"), so it can feed the 6-month list from CR-141.
- [x] PROD: run 0228 first, then push the files. Do not run 0212 again afterwards.

## CR-145 — Player earnings report for the admin
- [x] Request (Maciek, 2027-01-01): a simple, on-request summary of all players' flights and earnings, to tune the economy without searching the database.
- [x] `docs/sql/0230_cr145_admin_economy_report.sql` (manual, replayable; requires 0114, 0146, 0192): `admin_economy_report(days)` and `admin_economy_player(user, days, cursor)`, admin only, read only. Works for past data. No new table, column, index, trigger or cron; ledger, flights, quotes and settlements unchanged.
- [x] Admin → Economy & markets → Player earnings: 7 / 30 / 90 days; players, aircraft, tiers, flight types, ledger by entry type. Click a player for their ledger and flights (50 per page, keyset).
- [x] Flight profit = frozen `settlement.net`. Result = running entries of the ledger (same split as Finances, plus the later bonuses) and pilot commissions; purchases, deposits, grants and transfers are shown apart. Flights clawed back in PIREP review are left out.
- [x] One aggregate read when the section is opened, 15-minute cache, no polling. Local PostgreSQL 16 with 20,000 flights and 200,000 ledger entries: 0.5 s for 30 days, 2.5 s for 90 days.
- [ ] PROD: run 0230 first, then push the files.

## CR-146 — "Recent global" on the departures board
- [x] Request (Maciek, 2027-01-01): when nobody is flying, show the last flights of all players; two on the board, 20 after Expand, completed flights only, no earnings, no constant refreshing.
- [x] `docs/sql/0231_cr146_world_recent_flights.sql` (manual, replayable; requires 0146, 0182): `world_recent_flights()` returns the last 20 completed ACARS flights with airline, route, aircraft, distance and landing time. Without web-test flights, flights clawed back in PIREP review and closed airlines. Read only; uses the existing index `flights_radar_completed`. No new table, trigger or cron; ledger, flights and settlements unchanged.
- [x] Dashboard → Operational flights → Global: switch Live / Recent global. Global opens on Recent global by itself when no flight is active. The full-size board has the same view as a tab. The radar board is unchanged.
- [x] One read when the view is first shown, 10-minute cache in the browser, no polling. Expand or a later visit asks again only when the list is older than 10 minutes. No server-side snapshot table: the read costs about as much as reading a snapshot would.
- [ ] PROD: run 0231 first, then push the files.

## CR-147 — Maintenance mode
- [x] Request (Maciek, 2027-01-02): close dispatch for maintenance or an outage, let flights in progress finish, show "System maintenance - estimated time of completion xx:xx zulu (UTC)". Backups, ordinary migrations and the end of a season do not need it.
- [x] `docs/sql/0232_cr147_maintenance_mode.sql` (manual, replayable; requires 0092, 0134, 0145, 0152, 0153, 0185, 0209; anchors `/*CR147:*/`): `maintenance_windows` (at most one open), trigger `a00_maintenance_dispatch` on every new flight. Before a planned start only flights that land in time (planned minutes + 30 min) can be dispatched; after "close dispatch now" or the start, none. Admins can dispatch to test. PIREP, settlement and continuation after a diversion are never blocked.
- [x] Flights in progress: resume up to 60 min after the work instead of 20 min after the last position; the 3 h sweep (CR-51) waits; distance flown while the server was offline counts for tracking coverage when the speed is possible; the work is not a delay in reputation. Mission deadlines are not extended.
- [x] The notice comes with the existing `site_public_settings()` reply (10 min cache, 1 min during maintenance, no polling, no new request) and is remembered in the browser for the time the database is offline. Discord posts through the CR-59 queue in #world-ops: announcement, 1 h reminder, start, new time, end, cancelled.
- [x] Admin → Site & system → Maintenance mode: plan, start now, backdate an outage (up to 24 h), change the time, optional message to players (280 characters, notice and Discord), end; flights in progress with planned landings. One read on open, Refresh button.
- [ ] PROD: run 0232 first, then push the files. After any replay of 0134, 0144, 0145, 0152, 0153, 0184 or 0185 run 0232 again.
- [ ] Next ACARS release: show the notice in the client.

## CR-148 — Ship warehouse goods to any airport by ICAO code
- [x] Finding (Maciek, 2027-01-02): ENVA → EPOK has a synergy (Electronics), but the warehouse window does not offer EPOK. Cause: the list keeps only the 400 largest airports around the hub before it looks for buyers. The server never refused such a shipment.
- [x] `docs/sql/0233_cr148_warehouse_icao_check.sql` (manual, replayable; requires 0175, 0196, 0202, 0203; anchors `/*CR148:*/`): `warehouse_check_destination(hub, destination)` compares the imports of one airport with the goods in stock. No 1,500 NM limit; range, runway and MTOW are checked by the quote and the dispatch as before.
- [x] New rule `warehouse_min_nm` (50 NM, as the list already had) also in `warehouse_load_quote` and `dispatch_warehouse_load`, so two own FBOs next to each other cannot feed each other's booms.
- [x] The destination list shows demand and rate as the dispatch prices them (a full cargo pool counts as 100 % demand, a boom at the hub raises the limit). Prices, frozen quotes, settlements and the ledger are unchanged.
- [x] /bases → warehouse window: field "Check another airport (ICAO)". One read per Check (about 300 bytes), 10-minute cache, nothing while typing, no polling.
- [ ] PROD: run 0233 first, then push the files. After any replay of 0196 or 0203 run 0207 and 0233 again.
- [ ] Later: "Ship from <hub>" link next to the synergy on the airport panel.

## CR-149 — UTC clock on the Dashboard
- [x] Request (Maciek, 2027-01-02): the game runs on UTC, but many players live far from GMT, so the Dashboard needs an elegant UTC clock.
- [x] `UtcClock.tsx` beside the "Operations Center" title: analogue dial, digital HH:MM:SS Z, UTC date, and the player's own time with its offset when it differs from UTC. Between 1024 and 1279 px the dial is hidden; the live events strip (CR-106) takes the space that is left, at most 56 %, and stays on the same row.
- [x] Device clock only: no request, no polling, no SQL. Stops while the tab is hidden; only the clock re-renders each second.
- [x] Guide: one line about UTC and the clock.
- [ ] Push the files.
