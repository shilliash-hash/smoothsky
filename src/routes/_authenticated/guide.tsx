import { LEGAL_OPERATOR } from "@/lib/legal";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import { BookOpen, Building2, Compass, Heart, Package, PlaneTakeoff, Radio, UserRound, Wrench } from "lucide-react";
import { AppShell } from "@/components/game/AppShell";
import { KOFI_URL } from "@/lib/support";
import { SupportTermsLink } from "@/components/game/SupporterBadge";
import { HowToStartVideo } from "@/components/game/HowToStartVideo";
import { GuideFilms } from "@/components/game/GuideFilms";
import { useDonationsEnabled } from "@/lib/site-settings";

/**
 * Pilot's Operations Manual (/guide). Replaces the legacy "SmoothSky rules" modal.
 * 100 % static: no Supabase reads, no server functions, no polling. The only state is the
 * selected chapter, kept in the URL (?ch=) so chapters can be linked directly.
 * Deliberately free of economy_config / operating_rules numbers: it explains how the game
 * works and which decisions pay off, the live numbers stay in the screens that quote them.
 */
const CHAPTERS = ["first-flight", "fleet", "operations", "fbo", "cargo", "freelancer"] as const;
type Chapter = (typeof CHAPTERS)[number];
const isChapter = (v: unknown): v is Chapter => typeof v === "string" && (CHAPTERS as readonly string[]).includes(v);

export const Route = createFileRoute("/_authenticated/guide")({
  validateSearch: (search: Record<string, unknown>): { ch?: Chapter } => (isChapter(search["ch"]) ? { ch: search["ch"] } : {}),
  head: () => ({ meta: [
    { title: "Pilot's Operations Manual — SmoothSky" },
    { name: "description", content: "The SmoothSky Pilot's Guide: first flight with ACARS, leasing vs. ownership, fuel and maintenance, FBO strategy, freighters, missions, leagues and the freelancer career." },
  ] }),
  component: GuidePage,
});

type Step = { title: string; body: ReactNode };
type Block = { heading: string; steps?: Step[]; points?: ReactNode[]; warning?: ReactNode };
type ChapterDef = { id: Chapter; code: string; label: string; icon: ComponentType<{ className?: string }>; title: string; lead: string; blocks: Block[]; captain: ReactNode };

const L = ({ to, children }: { to: "/profile" | "/market" | "/dispatch" | "/dashboard" | "/radar" | "/bases" | "/missions" | "/leaderboard" | "/logbook" | "/finances" | "/crew" | "/used-market" | "/alliances"; children: ReactNode }) =>
  <Link to={to} className="readout text-primary underline-offset-2 hover:underline">{children}</Link>;
const K = ({ children }: { children: ReactNode }) => <span className="readout rounded-sm border border-border bg-background/40 px-1 py-px text-[0.85em] text-foreground">{children}</span>;

const MANUAL: ChapterDef[] = [
  {
    id: "first-flight", code: "01", label: "First Flight & ACARS", icon: Radio,
    title: "From sign-up to your first settled flight",
    lead: "Every SmoothSky flight is flown for real in your simulator and reported by the ACARS client. The web app plans and pays; the sim is where the work happens.",
    blocks: [
      { heading: "Before-start checklist", steps: [
        { title: "Generate your ACARS key", body: <>Open <L to="/profile">/profile</L> and find the <K>ACARS Connection</K> card. Reveal and copy your personal key. Treat it like a password: if it ever leaks, press <K>Regenerate key</K> and the old one stops working at once.</> },
        { title: "Connect SmoothSky ACARS", body: <>Download the lightweight SmoothSky ACARS desktop client from our <a className="text-primary hover:underline" href={LEGAL_OPERATOR.discord} target="_blank" rel="noopener noreferrer">Discord</a> (Windows and macOS). It is not digitally signed yet, so Windows or macOS may show a warning the first time you open it. Install it, paste the key and start it next to <K>MSFS 2020 / 2024</K> or <K>X-Plane</K>. The status dot next to your company code in the top bar lights up when the client is talking to SmoothSky.</> },
        { title: "Lease your first aircraft", body: <>Go to <L to="/market">/market</L>. Leasing is the low-cost way in: you pay a refundable deposit and a weekly rent instead of the full price. Pick a type your licence tier allows and that suits the airports around your home base.</> },
        { title: "Plan, load and refuel in Dispatch", body: <>In <L to="/dispatch">/dispatch</L> choose a destination from the Route Board (or type an ICAO), pick the flight mode, set passengers and cargo, and plan your fuel. You can import a SimBrief OFP to prefill the route and weights. Fuel is taken from the departure airport's real stock, so check it is there before you commit. New here? Switch on <K>Guide</K> at the top of the page: it shows every step in place.</> },
        { title: "Fly it", body: <>Load the same aircraft at the departure airport in your sim. ACARS streams your position to the Live Radar; the first report takes your flight airborne. If the sim crashes, restart the client: it resumes the active flight within the reconnect window.</> },
        { title: "Send PIREP", body: <>After landing, taxi in, park and shut the engines down, then press <K>Send PIREP</K> in the client. The flight is settled in your ledger, the aircraft moves to the destination and the <L to="/dashboard">dashboard</L> announces the arrival. Missed it? Press <K>Details</K> next to the flight in <K>Transaction history</K>, or open <K>Debrief</K> in the <L to="/logbook">Logbook</L>, at any time.</> },
      ] },
      { heading: "Good to know", points: [
        <>The quote you see at dispatch is frozen. Prices that move afterwards never change a flight you already have in the air or one that is already settled.</>,
        <>ACARS checks that your fuel burn, position and landing are physically plausible. Flying honestly is always the fastest way up.</>,
        <>Weather or runway trouble? You can divert, and continue from the alternate later without losing the flight. It works for owned, leased and Spot Rental aircraft: see <strong>Diverting to another airport</strong> below.</>,
        <>Your <K>Pilot career</K> card in <L to="/profile">/profile</L> keeps your block hours, countries, best landing and touchdown grades across every airline you fly for. Touchdown records count ACARS flights only.</>,
        <>Prefer to fly for others? A pilot-only career lets you apply to an airline (Roster or Freelance) from your <L to="/profile">Profile</L>; once the owner accepts, fly its aircraft in <L to="/crew">Crew ops</L>. You can hold one airline flight at a time, your flights move the airline's reputation only after the owner switches you on, and only the owner can abandon a diverted contract.</>,
      ] },
      { heading: "System maintenance", points: [
        <>Planned work on SmoothSky is announced at the top of every page and on Discord, in zulu time (UTC). Until it starts you can dispatch any flight that lands in time; during the work no new flights can be dispatched.</>,
        <>A flight in progress is safe. Finish it as usual and keep ACARS running: it sends the position and the PIREP as soon as the server answers. If ACARS was closed, you can resume the flight until 60 minutes after the work ends. The time of the work does not count as a delay.</>,
      ] },
      { heading: "Pausing a flight", steps: [
        { title: "Need a break? Press Pause flight", body: <>In the ACARS client press <K>Pause flight</K>. It pauses the simulator and starts a countdown from <K>90:00</K>: that is all the pause time one flight gets, however many times you pause. The web app shows <K>ACARS · PAUSED</K> while it runs. Fuel is frozen at the moment you pause and the client shows it, so you can check it afterwards.</> },
        { title: "Resume where you paused", body: <>Press <K>Resume</K> in ACARS and the simulator continues. If you paused with the simulator's own key or menu instead, unpause it there. If the other side does not react, ACARS tells you what to do; follow the message.</> },
        { title: "Left it paused too long?", body: <>When the 90 minutes are used up, the flight is interrupted: you have a final 20 minutes to resume it. After that the flight can only be cancelled, exactly as after a lost connection.</> },
        { title: "Long haul: pause on TOD", body: <>On flights of about five hours or more you may hold the aircraft before the descent (within 300 nm of the destination, above FL100, once per flight, up to 12 hours). ACARS offers it as <K>TOD hold</K> and the web app shows <K>ACARS · TOD HOLD</K>. It does not use your 90 minutes and does not count as a delay.</> },
        { title: "What a pause costs", body: <>A pause counts as a delay: punctuality is measured on the wall clock from departure to arrival. Your flight time for fuel-burn and speed checks leaves the pause out, so a long break never makes a flight look suspicious.</> },
        { title: "Fuel and position while paused", body: <>You may add up to 12 gal while paused (some aircraft only take +10 gal steps). More than that, or a different position after unpausing, sends the flight to review. Do not move the aircraft with slew or a teleport while paused.</> },
      ], warning: <><strong>Pause and resume in the same place:</strong> both in ACARS, or both in the simulator. Mixing them can leave the simulator paused. In MSFS, <K>Active Pause</K> is not a pause: the aircraft keeps flying on the map while the screen looks frozen, so ACARS keeps running and nothing is counted.</> },
      { heading: "Diverting to another airport", steps: [
        { title: "Any aircraft can divert", body: <>Owned, leased and Spot Rental (one-flight) aircraft all follow the same procedure, in an airline or as a freelancer. There is nothing to press in flight: land at another airport, park and press <K>Send PIREP</K> as usual. ACARS recognises where you landed and records a diversion instead of an arrival.</> },
        { title: "Choose a suitable alternate", body: <>It must be an airport SmoothSky knows, with a runway long enough for your aircraft and a surface it accepts (see the airframe card). Going back to the airport you departed from does not count as a diversion.</> },
        { title: "The contract goes on hold", body: <>The flight shows <K>DIVERTED</K> and the aircraft stays at the alternate. Passengers and cargo remain on board and cannot be changed. You pay the landing fee there; the flight revenue is paid only when you reach the original destination.</> },
        { title: "Continue when you are ready", body: <>Open <K>Divert resolution</K> in <L to="/dispatch">/dispatch</L> (guest and roster pilots: <L to="/crew">/crew</L>), choose your target fuel and press <K>Continue leg</K>. Load that fuel in the simulator before you taxi, then fly with ACARS to the original destination. You may divert again on the way. <K>Cancel continuation</K> returns the contract to hold at the alternate and refunds any fuel bought for that leg.</> },
        { title: "Or abandon the contract", body: <><K>Abandon contract</K> ends the flight with no revenue. Fuel and landing costs already paid are not returned, and an airline's reputation drops. Only the owner can do it.</> },
      ], points: [
        <><strong>Owned:</strong> the fuel left in the tanks stays there, so you buy only what is missing, at the alternate's price. If you abandon, the aircraft becomes available at the alternate.</>,
        <><strong>Leased:</strong> the same as owned, and the weekly rent keeps running while the aircraft waits. If the lease ends in the meantime, renew it before you continue, or abandon the contract and then return the aircraft.</>,
        <><strong>Spot Rental:</strong> the rental stays yours until the original destination, with no second rental fee, and the deposit stays locked until then. Fuel is billed after each landing. If you abandon, the rental ends: the deposit comes back, the rental fee does not.</>,
        <>The landing at the alternate counts like any other landing: its hours go to the maintenance counters, a hard landing can cause a defect or AOG, and a Spot Rental pays the hard-landing surcharge or loses the deposit. You can still finish the contract on hold; a damaged aircraft has to be repaired before its next new flight.</>,
        <>A diverted flight waits for you: it is never cancelled automatically, so you can continue another day. Mission and delivery deadlines keep running, though, and you cannot dispatch another flight until you continue or abandon this one.</>,
        <>A flight completed after a diversion is not rated for punctuality and scores slightly lower for completion. That is far better for your reputation than abandoning it.</>,
      ], warning: <><strong>Do not press Recall or cancel the flight in the air to divert.</strong> That ends the contract, and with a Spot Rental you lose the rental fee. Land at the alternate and send the PIREP.</> },
      { heading: "Real weather (METAR match)", steps: [
        { title: "What it is", body: <>An optional bonus for landing in <em>real</em> difficult weather. It needs ACARS 1.6.0 or newer and a simulator that shows real weather (MSFS live weather, X-Plane real weather, Active Sky, Strata Wx, SayIntentions and similar all work; no online network is needed). Nothing is lost if you do not use it: a flight without a match is rated exactly as it would be without this feature.</> },
        { title: "1 · What the real weather was", body: <>After the PIREP we take the METAR valid at your touchdown (at most 75 minutes old) from the airport you landed at, or from the nearest reporting station within 20 NM. Only the METAR decides how hard the day was, and each condition adds a point (level 0–3): <K>crosswind</K> of 15 kt or more on your final track (25 kt = 2 points), <K>gusts</K> of 25 kt or more (or 15 kt above the mean wind), <K>IMC</K> (IFR +1, LIFR +2), <K>snow / freezing rain</K> and <K>thunderstorm</K>. Level 0 = an easy day.</> },
        { title: "2 · Did your simulator show it?", body: <>ACARS records your simulator's wind on the approach (a sample every 5 s below 3 000 ft, sent once with the PIREP). It is a <K>MATCH</K> when the wind on short final is within 10 kt of the METAR and, if both winds are at least 8 kt, the direction is within 30°. If the METAR reports a variable direction such as <K>070V140</K>, any direction inside that range plus 20° is accepted. Crosswind, gusts, snow and thunderstorm count only when the direction was compared (from 5 kt), because the simulator cannot confirm them any other way; IMC also needs low visibility in your simulator.</> },
        { title: "3 · Drift check", body: <>The path you actually flew must show the crab angle the reported wind would cause. A wind value that does not fit the way the aircraft really moved is not a match. Teleporting or slewing on final also fails it.</> },
        { title: "4 · What a match is worth", body: <><strong>Level 1–3:</strong> the landing part of your airline rating counts ×(1 + 0.10 × level), a late arrival is not held against you, and the airline gets a bonus of 3% × level of the flight revenue (at most 3 000 SC, three per day, only on flights of 20 NM or more, never after a hard landing or on a flight flagged for PIREP review). A record crosswind can be posted on Discord. <strong>Level 0 with a real wind (METAR 8 kt or more) and a simulator that blew at least half of it:</strong> no bonus, but up to 15% of the scheduled block time is forgiven for punctuality, because real winds aloft slow you down.</> },
        { title: "5 · The Flight Debrief", body: <>Open <K>Debrief</K> on the flight: the chart draws the METAR wind and your simulator wind on the last minutes before touchdown, and says <K>MATCH</K> when they agree. Below the chart you see both winds, the crosswind on your track, the drift check, the raw METAR, which conditions were credited, which were <em>not credited</em> (the simulator did not confirm them) and, after a no match, the exact reason (for example "direction differs by 65°").</> },
        { title: "Why did I get no match?", body: <><ul className="list-disc space-y-1 pl-5"><li>The wind in your simulator is not the real one (a preset, or weather injection not running yet): check the weather source before the flight.</li><li>The nearest METAR can be up to 20 NM from your runway and gusty days vary a lot: direction is compared only from 8 kt for that reason. On an easy day (level 0) nothing is at stake anyway.</li><li>The METAR was more than 75 minutes old at touchdown, or there is no station within 20 NM: the Debrief says "No METAR".</li><li>An older ACARS sends no approach data: "update ACARS to 1.6.0".</li><li>Weather in the simulator changed during the approach (the chart shows a jump): the last minutes decide.</li></ul></> },
      ], warning: <>The weather bonus is a bonus, never a penalty: a no match, a calm day or a missing METAR rates the flight exactly as before. Questions about a specific flight: send the flight number and a screenshot of its Debrief.</> },
    ],
    captain: <>Your landing rate is recorded on every ACARS flight. Smooth arrivals keep your airframe healthy, your passengers happy and your name on a leaderboard.</>,
  },
  {
    id: "fleet", code: "02", label: "Fleet: Leasing vs. Ownership", icon: PlaneTakeoff,
    title: "Rent the first wings, own the ones that earn",
    lead: "Both paths are valid. Leasing keeps cash free while you learn routes; owning pays off once an aircraft flies often and you plan to keep it.",
    blocks: [
      { heading: "When leasing makes sense", points: [
        <>Low barrier to entry: a deposit and weekly rent instead of the full purchase price.</>,
        <>Ideal for trying a new type or region before committing your savings.</>,
        <>Spot Rental (one flight): the rental fee is <strong>non-refundable</strong>. A cancelled, auto-cancelled or abandoned flight, including after a simulator crash you could not resume within 20 minutes, loses the fee; only the deposit comes back. Rent a big aircraft only for a flight you can finish in one session. If you have to land elsewhere, a diversion keeps the rental: see <Link to="/guide" search={{ ch: "first-flight" }} className="readout text-primary underline-offset-2 hover:underline">Diverting to another airport</Link>.</>,
        <>The number of active lease contracts is limited, so leasing alone will not grow a large fleet.</>,
        <>Longer contracts are cheaper per week: 2 weeks −5%, 3 weeks −7%, 4 weeks −9%, 10 weeks −12%, 26 weeks −16%. The rate is fixed until the contract ends, and a renewal discount comes on top. Freelancers can sign for up to 4 weeks.</>,
        <>If you end a lease early, the lessor keeps part of the deposit and corrects the discount to the full weeks you kept. Example: leaving a 26-week contract after 8 weeks counts as a 4-week discount. The exact amount is shown before you confirm.</>,
        <>Rent runs whether you fly or not. An idle leased aircraft is a pure cost; return it or terminate early when it stops earning.</>,
        <>Lessors charge an insurance fee on every leased flight. It is shown in your Dispatch quote.</>,
      ] },
      { heading: "When to buy", points: [
        <>No rent and no lessor insurance: every flight keeps more of its revenue.</>,
        <>Cheaper checks in the Maintenance Bay of your own FBO than a leased aircraft gets.</>,
        <>Airframe and avionics retrofit (winglets / modern avionics) lowers the fuel bill of that airframe for good.</>,
        <>Give your aircraft its own name, shown on your fleet cards, and a custom registration under your home country's rules.</>,
        <>You can buy out a leased aircraft at any time, without a termination fee. The deposit counts toward the price, and every 4 paid weeks take another 0.5% off (10% at most).</>,
        <>Guaranteed buyback: SmoothSky Aircraft Brokers will always make an offer. An aircraft with a fresh heavy check gets a better one.</>,
        <>Owned aircraft do not count toward the lease limit, which is how bigger airlines grow.</>,
      ] },
      { heading: "Things to weigh", points: [
        <>Every airframe slowly loses value with flight hours, so buy what you will actually fly.</>,
        <>Each aircraft tier needs the matching licence, whether you lease, buy new or buy used.</>,
        <>Every airframe card shows its runway surface (paved only, or paved and unpaved) and its minimum runway before you rent, lease or buy. The same values filter missions, destinations and airport search. The minimum applies to landing and to choosing a destination; the game does not know your load, so it never blocks a take-off for runway length. Whether a heavy aircraft can really depart a short strip is up to you.</>,
        <>The aircraft details show each airframe's logbook since new, plus your own airline's hours, landing grades and last flights on it.</>,
        <>The <L to="/used-market">used market</L> can be a bargain, but check the hours and the maintenance history first.</>,
      ] },
    ],
    captain: <>A good first milestone: lease to learn, then buy the type you fly most once your cash comfortably covers it and still leaves a reserve for fuel and checks.</>,
  },
  {
    id: "operations", code: "03", label: "Fuel, Maintenance & Vacation", icon: Wrench,
    title: "Keep the airline flying, and resting",
    lead: "The world is shared: every airline draws from the same airport fuel tanks and passenger pools. Planning around that is half of good dispatching.",
    blocks: [
      { heading: "Fuel and passenger supply", points: [
        <>Each airport holds its own stock of <K>100LL</K> and <K>Jet-A1</K>. Every departure takes fuel out; the tanks refill gradually over time. Small fields can run dry when several airlines use them.</>,
        <>Passenger demand works the same way: a busy route empties its pool and recovers slowly. Spread your network instead of hammering one city pair.</>,
        <>Cargo travels onward too: after a landing, roughly a third to a half of the belly cargo you delivered stays in the destination's cargo pool (less for a web flight), and a smaller share stays at a freighter terminal, so a hub you feed has something to carry next. It never fills a pool completely.</>,
        <>An airport's <K>T level</K> (T1 to T7) sets the size of its passenger and cargo pools, its fees and its hub bonus. It comes from the airport's type and runway length; for the busiest airports in the USA and Europe it was raised to match their published passenger traffic (FAA and Eurostat, 2024). These are the values the economy is balanced on, not live statistics.</>,
        <>Fuel prices change from day to day and from airport to airport, and fuel and payload share the same MTOW budget.</>,
        <>Plan enough fuel for the trip plus a sensible reserve. The flight debrief compares your planned and actual burn: efficient flying saves money, an overburn costs it.</>,
        <>Fuel for an owned or leased aircraft is paid when you dispatch, so it is a separate, earlier entry in Transaction history. The Flight Debrief shows both: the fuel you bought before departure and the value of the fuel you burned.</>,
      ] },
      { heading: "Maintenance and the A / C / D checks", points: [
        <>Reliability drops slowly with flight hours and drops sharply after hard landings (above 600 fpm). Regular A-checks (+10%) keep a well-flown aircraft healthy until its C-check. Below 50% a minor defect opens, even if no check is due.</>,
        <><K>A-check</K> is the light, frequent service. <K>C-check</K> is the heavy one. <K>D-check</K> is the full overhaul that restores the airframe completely.</>,
        <>Book checks before they are overdue. A hard landing can cause a defect; a severe one grounds the aircraft as <K>AOG</K> until it is repaired.</>,
        <>Not every airport can perform every check; larger airports and your own Maintenance Bay offer more.</>,
      ] },
      { heading: "Ferry flights", points: [
        <>Choose the <K>Ferry</K> mode in Dispatch to reposition an empty aircraft: to a better market, to your hub, or to a maintenance airport.</>,
        <>An aircraft with a major defect may only fly an empty ferry to an airport that can fix it.</>,
      ] },
      { heading: "Vacation Mode", points: [
        <>Going away for a while? Start <K>Vacation Mode</K> in <L to="/profile">/profile</L> when no flights are active.</>,
        <>While it runs, weekly lease payments and FBO upkeep are frozen and dispatch is paused, so your airline does not bleed cash while you are offline.</>,
        <>Contract due dates shift by the time you were away. Vacation days come from a yearly allowance, and you can end it early.</>,
      ] },
    ],
    captain: <>Fixed costs never sleep. If you know you will be away for more than a few days, use Vacation Mode before you leave, not after you come back.</>,
  },
  {
    id: "fbo", code: "04", label: "FBO Network & Hub Strategy", icon: Building2,
    title: "Build a home and a network around it",
    lead: "A Fixed-Base Operator is your own infrastructure on the ground. One Main FBO is your HQ; up to two Satellite FBOs extend your reach.",
    blocks: [
      { heading: "What an FBO gives you", points: [
        <><K>Fuel contract</K>: cheaper fuel at that airport, frozen into your quotes.</>,
        <><K>Handling desk</K>: lower ground handling costs on your flights there.</>,
        <><K>Maintenance Bay</K>: an MRO hangar with better check availability and cheaper checks, best for owned aircraft.</>,
        <>An EFB <K>Airport Diagram</K> of every base on <L to="/bases">/bases</L>, with runways, taxiways and stands, plus a traffic summary of who operates there.</>,
        <>Visibility: airports with active FBOs appear on the <K>FBO registry</K> layer of the <L to="/radar">Live Radar</L>, so other airlines can see who is based where.</>,
      ] },
      { heading: "Choosing a hub", points: [
        <>Place the HQ where you fly most: a base pays off only when your aircraft actually pass through it.</>,
        <>Use Satellites to cover a second region or a busy destination, not to collect logos on the map.</>,
        <>FBOs cost a setup fee and weekly upkeep. If your finances fall behind, new investments are suspended until you recover.</>,
      ] },
      { heading: "Moving the HQ and closing Satellites", points: [
        <>The HQ can only move to an airport where you already run a Satellite FBO: open the Satellite first, then use <K>Relocate HQ here</K>.</>,
        <>Relocation costs a fee, has a cooldown before the next move, and is not possible during Vacation Mode or with outstanding obligations.</>,
        <>A Satellite is closed with <K>Schedule closure</K>: it keeps working during a countdown, you can cancel it in that window, and you recover part of the investment when it closes.</>,
      ] },
      { heading: "Airport development and Airport Special Ops", points: [
        <>Every airport has a <K>development level</K> (L1 to L5) and a bar. Passengers and cargo flown to or from it fill the bar: the share of its passenger pool plus the share of its cargo pool. Each next level needs 25 % more than the last. Everyone starts at L1.</>,
        <>A level never changes demand or ticket prices. It unlocks things for everyone: <K>Airport Special Ops</K> from L2, a public <K>Maintenance Bay L2</K> upgrade from L3, and a larger fuel farm.</>,
        <>It is a shared goal, so there is a daily limit to stop one airline from maxing out an airport by flying the same route over and over. One airline (all its pilots together) can add at most <K>20 % of an airport's bar per UTC day</K> by default, counted separately for each airport. A departure counts for the departure airport and a landing for the arrival airport, both against the same daily limit. At a small airport a single large flight can use up the whole 20 %, so a second flight on the same day may add nothing: that is intended, not a bug. The day resets at 00:00 UTC, and a full bar levels up at the next 03:15 UTC check.</>,
        <>ACARS flights count fully. Web/manual flights count half, where they are enabled. Ferry flights, hops under 20 NM and flights with no passengers or cargo do not count.</>,
        <><K>Hub bonus:</K> flights that start or end at your own FBO on a developed airport earn an extra <K>1 % of their revenue per level above L1</K> (L2 1 %, L5 4 %). You need 3 counted flights there in the last 30 days. It is paid once per flight, after landing, with ACARS only, and it does not apply to missions, relay legs or ferry flights.</>,
        <><K>Hub Connections:</K> once a day every active airport from L2 up publishes a route to a hub in another country, with a premium of <K>25 % at L2 up to 40 % at L5</K> of the flight revenue. Take it on <L to="/missions">/missions</L> with an aircraft parked at the hub, then fly normal flights with your own mix of passengers and cargo. You may make up to two stopovers, so a turboprop can fly it too. The premium is paid when you reach the destination and replaces the hub bonus on those flights.</>,
        <>For the first 12 hours a Hub Connection is reserved for airlines that recently developed that hub; after that the first airline to take it gets it. One per player per UTC day, with 48 hours to arrive.</>,
        <>Airport Special Ops appear rarely and run for a few days. They are long relay shipments from the developed airport, close to the range limit of one aircraft tier, so they take at least two rotations. Anyone can fly them; find them in the <K>Airport Special Ops</K> tab on <L to="/missions">/missions</L> (the same shipments are also on the Relay Freight board). ACARS only.</>,
        <>The <K>Home base</K> card on the <L to="/dashboard">Dashboard</L> shows the same numbers for your home base and your two Satellite FBOs, so you do not need the radar: <K>T</K> is the airport class, <K>L</K> its development level, and <K>Your airline today</K> how much of the daily limit you have already used there. It updates after your own landing, or with the refresh button on the card. Satellites are one line each on the card; <K>Show details</K> opens their full numbers.</>,
        <>All times in SmoothSky are in <K>UTC</K> (zulu). The clock next to the title of the <L to="/dashboard">Dashboard</L> shows the current UTC time and date, with your own time below it when it is different.</>,
        <>The <K>ACARS printer</K> under the notice board on the <L to="/dashboard">Dashboard</L> prints one report a day about the previous UTC day: landings and departures of other airlines at your home base and Satellite FBOs, relay cargo they brought there, and airlines that took at least 10 % of the airport's fuel or cargo capacity. Flights count on the day they were settled. If nobody else flew there, it prints only your own number of flights; if you did not fly either, no paper comes out. Click the paper to read it and <K>Tear off</K> to clear it. Freelancers have no bases, so they have no printer.</>,
        <>On the <L to="/radar">Live Radar</L> an active Special Op is a pulsing beacon at the origin, a ring at the destination and a dotted line between them. Click the beacon for the details; the <K>Special Ops</K> layer switch hides them. A round badge with two linked dots marks a <K>Hub Connection</K>.</>,
      ] },
      { heading: "Scheduled routes (airlines only)", points: [
        <>On <L to="/bases">/bases</L> you can promise to fly a route every week: pick one of your FBOs, a second airport at least 50 NM away, your own <K>flight number</K> and a <K>weekly PAX target</K>. The route starts on the next Monday (00:00 UTC). Freelancers cannot run scheduled routes.</>,
        <>Slots: <K>5 routes</K> from your Main FBO and <K>3 routes</K> from each Satellite. A route between two of your own hubs uses one slot of the airport you chose first. One airline can have one route per airport pair.</>,
        <>Only ACARS landings on the route pair count, in either direction (a diversion counts only if it still ends on the pair). Ferry legs, missions and empty flights do not count. Hub Connection flights add passengers to the target but their revenue already has its own premium.</>,
        <><K>Weekly result</K> (settled after Sunday 23:59 UTC): target reached = reputation <K>+stake</K> and a bonus; at least <K>80 %</K> of the target = neutral, nothing changes; below 80 % = reputation <K>−stake</K>. The stake starts at <K>0.5</K> and grows by 0.1 for each week in a row you met the target, up to 1.0. All routes together move reputation by at most ±3 points a week.</>,
        <><K>Bonus</K>: 10 % of the route revenue that week, paid 48 hours after the week closes. If you carried more than you promised, the bonus is scaled by target ÷ carried, so promising little and flying a lot pays the same as an honest target. There is a weekly bonus cap per airline. A flight later reversed also takes back its share of the bonus.</>,
        <><K>Freeze</K>: pause a route from next Monday, or this week if no flight has counted yet. A frozen week costs and pays nothing and the streak waits. After 4 frozen weeks in a row the route ends. Weeks in Vacation Mode count as frozen when the target was not met.</>,
        <><K>Target changes</K> apply from the next Monday. <K>Delete</K> ends the route after the current week: that week still settles, the streak is lost, the reputation already earned stays, and the slot frees up afterwards. A route that has not started yet is deleted at once. Closing the FBO ends its routes.</>,
        <>Other players see your route numbers, pairs and streak in your airline dossier, but never your weekly target.</>,
      ] },
      { heading: "Connecting passengers (airlines only)", points: [
        <>When you land passengers at one of your <K>own hubs</K> (home base or an open FBO) with ACARS, some of them want to fly on. They wait up to <K>48 hours</K> for a flight to be dispatched to their destination: one of your hubs or scheduled routes, a hub of your alliance, or a hub of another airline.</>,
        <>You do not reserve anything. Dispatch a normal flight from the hub to that destination: connecting passengers <K>board first</K>, up to the number of passengers you selected, and pay the normal fare. They are part of the airport's passenger pool, not extra people.</>,
        <>They are listed in the <K>Network</K> tab on the <L to="/dashboard">Dashboard</L>, on the airport card on the <L to="/radar">Live Radar</L> and in Dispatch. <K>Pick up</K> marks people waiting at another airline's hub for a flight to yours. Any airline may take them first; the final number is confirmed when you dispatch.</>,
        <>Cancelling a flight before it is settled puts them back with their original deadline. After a diversion they stay on board and count once you reach their destination. Nobody pays a penalty when time runs out: they simply return to the ordinary pool.</>,
        <><K>Hub satisfaction</K> (50 to 100) shows how many of them reached their destination in the last 14 days. A weekly average of 70 adds 0.25 reputation and 85 adds 0.5, inside the same ±3 points a week as scheduled routes. It does not matter who flies them: your hub gets the full credit when another airline does.</>,
        <>To see who waits at <K>every</K> hub, open the full-size departures board on the Dashboard and choose <K>Connections</K>. <K>Local PAX</K> estimates how many ordinary passengers can fill the rest of the aircraft, and airports where you have a free passenger aircraft are marked. Passengers you fly for other airlines are counted in your airline dossier.</>,
        <>A passenger changes planes once, never flies back to where the trip started, and both flights are at least 50 NM. Vacation Mode pauses the score.</>,
      ] },
    ],
    captain: <>Before relocating, park your aircraft where the new hub will be and finish their checks. A move is cheap compared with a fleet scattered far from its maintenance.</>,
  },
  {
    id: "cargo", code: "05", label: "Freighters, Missions & Leagues", icon: Package,
    title: "Cargo, contracts and a name on the board",
    lead: "Passengers are only part of the game. Freight, urgent contracts and the community relays reward pilots who plan well and land softly.",
    blocks: [
      { heading: "Belly cargo vs. dedicated freighters", points: [
        <>In <K>Commercial</K> mode a passenger aircraft carries bags and some cargo in its lower hold alongside passengers.</>,
        <>Dedicated freighters (marked <K>FREIGHTER</K> in the market) fly in <K>Freighter</K> mode and load from a separate freighter terminal at each airport, so they do not compete with belly cargo.</>,
        <>A full freighter out-earns its passenger twin; a half-empty one does not. Freighters reward hub-to-hub planning.</>,
        <>Airports marked <K>ISOLATED</K> (Remote) pay a bonus on tickets and cargo, frozen in your quote. Bush pilots, this is your market.</>,
      ] },
      { heading: "Missions board", points: [
        <><L to="/missions">/missions</L> offers MEDEVAC, AOG cargo, VIP and Group charters, and Relief flights with fixed payouts and deadlines. Every mission carries a category pill (General Aviation T1–T3, Bizjet T4, Regional T5, Medium Range T6, Long Haul T7, Cargo T2–T3 / T4–T5 / T6–T7): you see the pills that match the aircraft in your fleet, and only an aircraft of that tier can accept and fly it. Your aircraft must already be parked at the origin; late delivery cuts the payout.</>,
        <>Pick the aircraft for an accepted mission, a relay leg or a warehouse shipment and the fuel panel opens: the same slider, fuel prices and SimBrief import as in <L to="/dispatch">/dispatch</L>. Route and load stay fixed, so a SimBrief plan to another airport is not accepted. Unused fuel stays in your own or leased aircraft.</>,
        <>Relief missions marked <K>LIVE CRISIS</K> follow real-world earthquakes, wildfires, volcanoes and storms.</>,
        <><K>Relay Freight</K> is cooperative: big shipments are carried leg by leg by several airlines. Each leg is paid for the real progress it makes toward the final destination, not for the miles flown. <K>Lifts from T5</K> on a shipment means T5 is the lowest tier with an aircraft that can lift it; any aircraft with enough capacity may fly it.</>,
        <>Touchdown quality matters on relays: a hard landing damages the cargo and a severe one destroys it.</>,
      ] },
      { heading: "Departures board", points: [
        <>The Solari-style <K>FIDS</K> departures board on the <L to="/dashboard">dashboard</L> and the <L to="/radar">radar</L> shows what is flying in the SmoothSky world right now, including your own flights.</>,
        <>When nobody is flying, <K>Global</K> on the dashboard shows <K>Recent global</K>: the latest landings of all airlines. The board shows two; expand it to see the last 20. Only completed ACARS flights are listed, without earnings.</>,
      ] },
      { heading: "Specialization leagues", points: [
        <>Beyond net worth, the <L to="/leaderboard">leaderboard</L> runs eight flying leagues: <K>Bush Master</K>, <K>Globetrotter</K>, <K>GA</K>, <K>Bizjet</K>, <K>Regional</K>, <K>Longhaul</K>, <K>Cargo</K> and <K>🧈 Butter Boss</K>.</>,
        <>Butter Boss crowns the softest average touchdown from ACARS, overall and per aircraft tier.</>,
        <>A Business & Community group adds <K>Freighter Kings</K>, <K>Contract Hunter</K> and <K>Apes Strong Together</K> for relay partners.</>,
        <>Every league has a <K>season</K> ranking that resets each season, next to the all-time ranking. The top three of each league keep a permanent <K>trophy</K> on their public dossier; the page shows the days left and your current rank. Trophies are cosmetic only: they never pay out money.</>,
        <>To keep seasons fair, only a few flights per route and day count, Smooth Landing needs a minimum number of landings, a medal needs a minimum number of flights in that league, and results that come from an exploit can be removed before the trophies are handed out.</>,
        <>The <K>Beta Season</K> ran before SmoothSky opened to everyone. Its leaders keep a Beta Season trophy and active beta pilots a <K>Beta Pilot</K> badge for good.</>,
        <>A top-3 place in any league also shows as a badge on your public company dossier; click an airline on the leaderboard to see its badges and Butter Boss tiers.</>,
        <>Landing records, new airlines, new bases, hiring airlines, crises and a twice-daily ops digest are posted automatically to the SmoothSky Discord. Only your callsign, airline, aircraft and route are shown, never money; you can hide your callsign on your <L to="/profile">Pilot profile</L>. In a flight's Debrief you can also create a public flight card (a link and an image for Discord or Reddit) from a flight you flew yourself: you choose whether it shows your callsign and the flight details, it never shows money, and you can withdraw it at any time.</>,
      ] },
      { heading: "Alliances (airlines only)", points: [
        <>Up to six airlines can form an <L to="/alliances">alliance</L>: a shared name and tag, a season <K>Alliance Cup</K> and cosmetic trophies. There is no shared bank account, every airline keeps its own money.</>,
        <>The Cup adds up the ACARS flight hours each member flies while it belongs to the alliance (smoother landings count a little more). The three best airlines of an alliance count, with the same anti-farming limits as the leagues.</>,
        <>Inside an alliance only one airline may have a base at each airport, so alliances spread across the map. If a base would clash, close or relocate it before you join.</>,
        <><K>Crew exchange</K>: a member can open its aircraft to partners and set a commission. The partner flies with ACARS, the result goes to the owner of the aircraft and the pilot gets the commission, up to a weekly limit. You need 7 days in the alliance first, and an alliance can have one such flight in progress at a time.</>,
        <>Hubs of your partners are also destinations for your connecting passengers.</>,
        <>New accounts need a few days of history and settled ACARS flights before they can found or join an alliance. After leaving you wait 14 days before joining another.</>,
      ] },
      { heading: "Commodity warehouse (airlines only)", points: [
        <>The warehouse is a paid <K>FBO module</K>: build it on a base card in <L to="/bases">/bases</L> for a one-time price and a small weekly upkeep. Any airport level will do, and every airport level adds more space. Freelancers cannot use it.</>,
        <><K>Direct factory deal</K>: while a production boom is <K>active</K> at your hub, you can order the goods it produces straight from the factories. They never come from the shared cargo pools or the boom itself. There is a limit per airline for each boom and an order fee paid up front, with no refund.</>,
        <>An order arrives in tranches over the next hours, always before the boom ends. Each tranche is a lot with a <K>shelf life</K>: perishables keep about a day and a half, pharma three days, other goods two weeks. An expired lot is lost. The oldest lot always ships first.</>,
        <>Every lot keeps a <K>locked bonus</K> of half the boom ceiling (15 % by default). When you ship, you get the locked bonus or the live market rate of the destination, whichever is higher. The price is fixed at dispatch like any quote.</>,
        <>Goods only go to airports that <K>import</K> that category. The warehouse window lists larger airports that need them; type an <K>ICAO code</K> to check any other airport at least 50 NM away. Then <K>Ship</K> with an aircraft parked at the hub. One flight can carry any mix of goods the destination imports, and <K>Fill the rest with market cargo</K> tops up the hold from the airport pool at the normal rate. A passenger aircraft takes passengers too, within MTOW.</>,
        <>A cancelled flight brings the goods back to the warehouse and market cargo back to the airport. A landing uses them up, also after a diversion. Half of a warehouse delivery counts towards a new boom at the destination.</>,
      ] },
    ],
    captain: <>Pick one league that fits your flying and aim for it. A focused airline climbs faster than one that tries everything at once.</>,
  },
  {
    id: "freelancer", code: "06", label: "Freelancer & Private Aircraft", icon: UserRound,
    title: "Fly on your own account, without an airline",
    lead: "A freelancer is a pilot with a small business of one. You start with little cash and one small aircraft, and you can turn the business into an airline when you are ready.",
    blocks: [
      { heading: "How to start", steps: [
        { title: "Choose the freelancer path", body: <>New players pick it on the career screen. If you already fly as a pilot without a company, open <L to="/profile">/profile</L>. The freelancer start is available once per account.</> },
        { title: "Rent or lease a small aircraft", body: <>Open <L to="/market">/market</L>. You use one work aircraft at a time, from the small tiers, rented for one flight or leased for a few weeks. A rental can be picked up near your home airport or near the airport of your last landing.</> },
        { title: "Fly and earn", body: <>Use <L to="/dispatch">/dispatch</L> and <L to="/missions">/missions</L> like an airline does. Fares, fuel, fees and mission payouts follow the same rules.</> },
      ] },
      { heading: "What is different from an airline", points: [
        <>You do not buy aircraft for the business, open FBO bases, hire pilots, sell stakes, join alliances or take Relay Freight and Hub Connections.</>,
        <>You can still fly for airlines on a roster contract or as a guest pilot in <L to="/crew">/crew</L>. That commission goes to your pilot wallet, not to your business.</>,
        <>You are ranked on the pilot board, not on the airline boards and leagues.</>,
      ] },
      { heading: "Turning into an airline", points: [
        <>The card on your <L to="/dashboard">dashboard</L> shows two goals: net earnings and the number of flights. Only your own ACARS flights count.</>,
        <>At the goal your airline gets the normal starting capital and keeps half of your cash. The other half goes to your pilot wallet.</>,
        <>You may convert earlier. The airline then gets only the normal starting capital, and the cash above your freelancer start goes to your wallet.</>,
        <>The conversion cannot be undone on the spot. Your logbook, ratings and private aircraft stay with you. Contracts with other airlines end.</>,
      ] },
      { heading: "Closing your airline", points: [
        <>An airline owner can go back to freelancing with <K>Close the airline</K> in <L to="/profile">/profile</L>, when the option is open. The window shows every amount before you confirm.</>,
        <>Owned aircraft are sold to the broker, leases end under their normal terms and rentals are returned. FBO bases, warehouses, routes, pilot contracts and your alliance membership end. Stakeholders get their share of the cash.</>,
        <>The starting capital goes back. Part of the profit goes to your pilot wallet now, up to a limit, and the rest is frozen until you start an airline again. You begin with the freelancer capital.</>,
        <>Finish your flights first. A new or leased aircraft that cannot be sold or returned yet, an open PIREP review or leading an alliance also has to be sorted out before.</>,
        <>A new airline needs a waiting time and the full freelancer goal. There is no early start after closing.</>,
      ], warning: <>If the airline is in debt, the debt is written off, but your private aircraft and pilot wallet are lost.</> },
      { heading: "Private aircraft", points: [
        <>Buy one small aircraft from your pilot wallet in <L to="/profile">/profile</L>, or pick a used one on the <L to="/used-market">used market</L>. Only you can fly it.</>,
        <>Fly it from <L to="/crew">/crew</L>. Your wallet pays the costs and receives the profit.</>,
        <>It does not take the place of your work aircraft, and wallet money never moves into the business.</>,
      ] },
      { heading: "Private aircraft for airline owners", points: [
        <>An airline owner can also have one private aircraft from the small tiers. Look for the personal hangar in <L to="/profile">/profile</L>. It does not count toward the lease limit, and none of your pilots can fly it.</>,
        <>Fly it from <L to="/dispatch">/dispatch</L> like the rest of your fleet, also on missions that fit its seats and payload. The company pays the costs and earns the revenue.</>,
        <>The company may pay for the first one. When you sell it, the money goes to your private account, which pays only for the next private aircraft and never returns to the company.</>,
        <>To change the aircraft, sell the current one to the broker first. You see the offer and your balance after the sale before you confirm.</>,
      ], warning: <>Restructuring your company also takes the private aircraft and everything on the private account. The confirmation window shows exactly what you would lose.</> },
      { heading: "Breaks and a fresh start", points: [
        <><K>Account freeze</K> in <L to="/profile">/profile</L> stops your lease payments while you are away. It has a shortest length, needs a gap before the next one, and also pauses your flights for airlines.</>,
        <><K>Fresh start</K> helps when you run out of money: with no work aircraft and almost no cash you get your freelancer capital back. Your progress towards the airline returns to zero, and you have to wait before you can use it again.</>,
      ] },
    ],
    captain: <>Do not spend the whole starting capital on one rental. Keep enough for fuel and fees, and fly short, full legs first.</>,
  },
];

function GuidePage() {
  const donationsEnabled = useDonationsEnabled(); // CR-88
  const { ch } = Route.useSearch();
  const index = Math.max(0, MANUAL.findIndex(c => c.id === ch));
  const active = MANUAL[index]!;
  const prev = MANUAL[index - 1], next = MANUAL[index + 1];
  return <AppShell>
    <div>
      <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><BookOpen className="h-4 w-4" />Flight Deck · Pilot's Guide</p>
      <h1 className="mt-2 text-3xl font-semibold">Pilot's Operations Manual</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">Everything a new captain needs to run a SmoothSky airline: how a flight works, how to grow a fleet and where the good decisions are. Exact prices and rates always appear in the screen that quotes them.</p>
    </div>
    <div className="mt-6 grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <nav aria-label="Manual chapters" className="flex gap-2 overflow-x-auto lg:sticky lg:top-4 lg:flex-col lg:self-start lg:overflow-visible">
        {MANUAL.map(c => {
          const on = c.id === active.id;
          return <Link key={c.id} to="/guide" search={{ ch: c.id }} replace aria-current={on ? "page" : undefined}
            className={`flex shrink-0 items-center gap-3 rounded-sm border px-3 py-2 text-left text-sm transition-colors ${on ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground"}`}>
            <span className="readout text-xs text-amber">{c.code}</span><c.icon className="h-4 w-4 shrink-0" /><span className="whitespace-nowrap lg:whitespace-normal">{c.label}</span>
          </Link>;
        })}
      </nav>
      <article className="min-w-0 space-y-5" aria-labelledby={`chapter-${active.id}`}>
        <header className="instrument p-5">
          <p className="readout flex items-center gap-2 text-xs uppercase text-muted-foreground"><active.icon className="h-4 w-4 text-primary" />Chapter {active.code} · {active.label}</p>
          <h2 id={`chapter-${active.id}`} className="mt-2 text-2xl font-semibold">{active.title}</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{active.lead}</p>
        </header>
        {active.id === "first-flight" && <HowToStartVideo className="instrument p-5" />}
        <GuideFilms chapter={active.id} className="instrument p-5" />
        {active.blocks.map(block => <section key={block.heading} className="instrument p-5">
          <h3 className="readout text-xs uppercase tracking-wide text-amber">{block.heading}</h3>
          {block.steps && <ol className="mt-4 space-y-4">{block.steps.map((s, i) => <li key={s.title} className="flex gap-4">
            <span className="readout flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-primary/60 text-xs text-primary">{String(i + 1).padStart(2, "0")}</span>
            <div><p className="font-semibold">{s.title}</p><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{s.body}</p></div>
          </li>)}</ol>}
          {block.warning && <p role="note" className="mt-4 rounded-sm border border-destructive/60 bg-destructive/10 p-3 text-sm leading-relaxed text-destructive">{block.warning}</p>}
          {block.points && <ul className="mt-3 space-y-2">{block.points.map((p, i) => <li key={i} className="flex gap-3 text-sm leading-relaxed text-muted-foreground">
            <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70" /><span>{p}</span>
          </li>)}</ul>}
        </section>)}
        <aside className="rounded-sm border border-amber/50 bg-amber/10 p-4 text-sm text-amber">
          <p className="readout flex items-center gap-2 text-xs uppercase"><Compass className="h-3.5 w-3.5" />Captain's note</p>
          <p className="mt-1 leading-relaxed">{active.captain}</p>
        </aside>
        <aside className="instrument p-4 text-sm">
          <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><Heart className="h-3.5 w-3.5" />Supporting SmoothSky</p>
          {donationsEnabled ? (
            <p className="mt-1 leading-relaxed text-muted-foreground">SmoothSky is free: no subscription and no paid features. If you enjoy it, you can <a href={KOFI_URL} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-amber">support it on Ko-fi ↗</a>. Support is voluntary. Airline owners get the Supporter badge on their airline and nothing else: no SC, no discounts, no gameplay advantage. Put your airline's ICAO code in the Ko-fi message so the badge lands on the right company (badges are added by hand). See <SupportTermsLink />.</p>
          ) : (
            <p className="mt-1 leading-relaxed text-muted-foreground">SmoothSky is free: no subscription and no paid features. Donations are paused at the moment. See <SupportTermsLink /> for the rules that apply to earlier support.</p>
          )}
        </aside>
        <div className="flex justify-between gap-2 text-sm">
          {prev ? <Link to="/guide" search={{ ch: prev.id }} replace className="text-muted-foreground hover:text-primary">← {prev.code} {prev.label}</Link> : <span />}
          {next ? <Link to="/guide" search={{ ch: next.id }} replace className="text-muted-foreground hover:text-primary">{next.code} {next.label} →</Link> : <span />}
        </div>
      </article>
    </div>
  </AppShell>;
}
