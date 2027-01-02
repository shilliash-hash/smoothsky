import { createFileRoute, Link } from "@tanstack/react-router";
import { KOFI_URL } from "@/lib/support";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { accountHome } from "@/lib/account-home";
import { getWorldTelemetry } from "@/lib/world.functions";
import { getPublicSiteSettings } from "@/lib/site-settings.functions";
import { usePublicSiteSettings } from "@/lib/site-settings";
import { MaintenanceBanner } from "@/components/game/MaintenanceBanner";
import { Users, Package, Radio, MapPin, Building2, UserRound, PlaneLanding, HeartPulse, ChartNetwork, Wrench, Plane, Route as RouteIcon, Siren, Youtube, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/game/Logo";
import { FidsReadout } from "@/components/game/FidsReadout";
import { HowToStartVideo } from "@/components/game/HowToStartVideo";
import { IntroVideo } from "@/components/game/IntroVideo";
import { introVideoJsonLd, YOUTUBE_CHANNEL_URL } from "@/lib/youtube";
import { JOIN_LABEL } from "@/lib/beta-request";
import { DISCORD_URL, OG_IMAGE_URL, SEO_DESCRIPTION, SEO_TITLE, SITE_URL, siteJsonLd } from "@/lib/seo";
import { LegalFooter } from "@/components/legal/LegalFooter";
import apron from "@/assets/flight-deck-apron.webp.asset.json";

function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.058a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.331c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
    </svg>
  );
}

export const Route = createFileRoute("/")({
  loader: async () => {
    const [telemetry, site] = await Promise.all([getWorldTelemetry().catch(() => null), getPublicSiteSettings().catch(() => null)]);
    return { telemetry, site };
  },
  head: () => ({
    meta: [
      { title: SEO_TITLE },
      { name: "description", content: SEO_DESCRIPTION },
      { property: "og:title", content: "SmoothSky – Career Mode & Persistent World for MSFS & X-Plane 12" },
      { property: "og:description", content: "No grind, real stakes: a shared airline economy, freighters, co-op relay freight, real-world crisis missions and live ACARS across 31,000+ airports." },
      { property: "og:type", content: "website" },
      { property: "og:url", content: SITE_URL },
      { property: "og:site_name", content: "SmoothSky" },
      { property: "og:image", content: OG_IMAGE_URL },
      { property: "og:image:type", content: "image/jpeg" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "SmoothSky: free career mode and persistent world for MSFS and X-Plane 12" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: OG_IMAGE_URL },
    ],
    links: [{ rel: "canonical", href: SITE_URL }],
    scripts: [
      { type: "application/ld+json", children: siteJsonLd },
      { type: "application/ld+json", children: introVideoJsonLd },
    ],
  }),
  component: Index,
});

type Line = { title: string; body: string };

const easy: Line[] = [
  { title: "Your first flight already pays", body: "A normal commercial leg is profitable from day one. No weeks of empty hops to unlock the game." },
  { title: "Tier 1–3 from day one", body: "Every new pilot holds the first three licences. Higher ratings are a business decision, not hundreds of logged hours." },
  { title: "Rent, lease or buy", body: "Rent an aircraft for a single flight, lease with a refundable deposit, or buy once a type earns its keep." },
  { title: "Dispatch in three clicks", body: "Pick a Best Deal, auto-load the best mix, confirm fuel. SimBrief and the deep planning tools are there when you want them." },
  { title: "Life comes first", body: "Vacation Mode freezes rent, FBO upkeep and due dates while you are away. No streaks, no daily chores." },
];

const hard: Line[] = [
  { title: "A world you share", body: "Fuel tanks, passenger pools and freight stock are shared by every airline. Hammer one route and it dries up; small fields can run out of fuel." },
  { title: "Fixed costs never sleep", body: "Rent runs whether you fly or not and FBOs cost weekly upkeep. Overextend and your investments freeze until the books recover." },
  { title: "Your landing is on the record", body: "ACARS checks fuel, position and touchdown for physical plausibility. A hard landing can ground the aircraft or damage relay cargo." },
  { title: "Airframes age", body: "Reliability drops with hours and rough arrivals, checks come due and value depreciates. Buy what you will actually fly." },
  { title: "Every number is a decision", body: "Fuel and payload share one MTOW budget, prices change daily per airport, and an overburn costs real money." },
];

const crisisFacts = [
  { k: "Source", v: "Real-world feeds, refreshed several times a day" },
  { k: "Scale", v: "From a single bush relief run to a multi-airline airlift" },
  { k: "Payout", v: "Fixed and frozen when the mission is created" },
  { k: "Leagues", v: "Relief flights count toward Contract Hunter" },
];

const world: { icon: LucideIcon; code: string; title: string; points: string[] }[] = [
  { icon: Users, code: "Careers", title: "Owner, pilot or both", points: ["Found an airline and run its finances, fleet and bases", "Or go pilot-only: join a roster or take freelance jobs", "Buy stakes in other airlines and earn weekly dividends", "Your pilot career card follows you between airlines"] },
  { icon: ChartNetwork, code: "Economy", title: "A living supply and demand network", points: ["31,000+ airports with regional freight profiles", "Fuel prices move daily, airport by airport", "Shared fuel tanks and passenger pools refill over time", "Remote and bush airports pay a frozen bonus"] },
  { icon: Plane, code: "Fleet", title: "Rent, lease or own across 7 tiers", points: ["From bush singles to heavy long-haul jets", "Owned aircraft skip lessor insurance and can be retrofitted", "Used-aircraft market and a guaranteed broker buyback", "Every airframe keeps its own logbook since new"] },
  { icon: Package, code: "Freight", title: "Dedicated freighters", points: ["Nine freighters from the Caravan to the 777F", "Their own freighter terminal at every airport", "Belly cargo still flies with passengers", "A full freighter out-earns its passenger twin"] },
  { icon: HeartPulse, code: "Missions", title: "Urgent contracts", points: ["MEDEVAC, AOG parts, VIP and group charters", "Fixed payouts and real deadlines", "Relief missions tied to live world events", "Matched to aircraft sizes across all tiers"] },
  { icon: RouteIcon, code: "Co-op", title: "Multi-leg relay freight", points: ["Big shipments carried leg by leg by several airlines", "Each leg paid for real progress toward the destination", "Touchdown quality protects the cargo", "Built for pilots who like to fly together"] },
  { icon: Building2, code: "Bases", title: "FBO network and HQ", points: ["A Main FBO plus up to two Satellites", "Ground handling, fuel discounts and a Maintenance Bay", "Move your HQ as your network grows", "Airport diagrams with runways, taxiways and stands"] },
  { icon: Wrench, code: "MRO", title: "Wear that matters", points: ["Reliability drops with hours and rough landings", "A, C and D checks, hard-landing inspections, AOG", "Ferry flights to reach a maintenance airport", "Better checks at larger airports and your own bay"] },
  { icon: Radio, code: "ACARS", title: "Live radar and a lightweight client", points: ["Desktop ACARS for MSFS 2020/2024 and X-Plane 12", "Light on CPU and RAM while you fly", "Physics-checked fuel, position and touchdown", "Live world radar and a split-flap departures board"] },
];

const steps: Line[] = [
  { title: "Choose your path", body: "Start an airline or sign up as a pilot. Both paths share the same world." },
  { title: "Connect ACARS", body: "Copy your key from your profile into the desktop client and start it next to the sim." },
  { title: "Get an aircraft", body: "Rent one for a single flight or take a lease. Tier 1–3 is open from day one." },
  { title: "Dispatch in 3 clicks", body: "Pick a Best Deal, auto-load the best mix, confirm fuel. SimBrief import is optional." },
  { title: "Fly and send PIREP", body: "Land, park, send. The flight settles at once and the debrief shows what you earned." },
];

function LineList({ items }: { items: Line[] }) {
  return (
    <ul className="mt-1">
      {items.map((x) => (
        <li key={x.title} className="border-b border-border/50 py-3.5 last:border-b-0">
          <p className="font-semibold">{x.title}</p>
          <p className="mt-1 text-sm text-muted-foreground">{x.body}</p>
        </li>
      ))}
    </ul>
  );
}

function Index() {
  const { telemetry, site } = Route.useLoaderData();
  const { donations: donationsEnabled, betaRequests } = usePublicSiteSettings(site); // CR-88 / CR-90: seeded from the loader, no extra request on first paint
  const [entryError, setEntryError] = useState(false);
  const [home, setHome] = useState<"/dashboard" | "/profile" | "/onboarding" | null>(null);
  useEffect(() => {
    let active = true;
    async function enterAccount() {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        if (!data.session) return;
        const to = await accountHome(data.session.user.id);
        if (active) setHome(to);
      } catch {
        if (active) setEntryError(true);
      }
    }
    void enterAccount();
    return () => { active = false; };
  }, []);
  const fmt = (n: number | undefined) => (n === undefined ? "—" : n.toLocaleString("en-US"));
  const stats = [
    { icon: MapPin, label: "Active airports", value: fmt(telemetry?.airports) },
    { icon: Building2, label: "Airlines", value: fmt(telemetry?.airlines) },
    { icon: UserRound, label: "Registered pilots", value: fmt(telemetry?.pilots) },
    { icon: PlaneLanding, label: "Flights completed", value: fmt(telemetry?.flights) },
  ];
  return (
    <div className="deck-surface min-h-screen">
      <header className="border-b border-border bg-panel">
      <div className="mx-auto flex max-w-[1320px] items-center justify-between gap-4 px-6 py-5 md:px-8">
        <Logo />
        <nav aria-label="Sections" className="hidden gap-6 text-sm text-muted-foreground lg:flex">
          <a href="#no-grind" className="hover:text-foreground">No grind, real stakes</a>
          <a href="#world" className="hover:text-foreground">The world</a>
          <a href="#first-flight" className="hover:text-foreground">First flight</a>
        </nav>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" aria-label="Join the SmoothSky Discord server">
              <DiscordIcon className="h-4 w-4" /><span className="hidden sm:inline">Discord</span>
            </a>
          </Button>
          <Button asChild variant="outline" size="sm"><Link to={home ?? "/auth"}>{home ? "Open Flight Deck" : "Sign in"}</Link></Button>
        </div>
      </div>
      </header>
      <main className="pb-24">
        <MaintenanceBanner className="mx-auto my-4 max-w-[1320px]" />
        {entryError && <p role="alert" className="mb-4 text-destructive">Unable to open your account. Please try signing in again.</p>}
        <section className="world-hero">
          <img src="/landing-hero.png" alt="" aria-hidden="true" width={1472} height={841} fetchPriority="high" className="world-hero-image" />
          <div className="mx-auto max-w-[1320px] px-6 pb-16 pt-14 md:px-8 md:pb-20 md:pt-20">
          <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><span className="h-1.5 w-1.5 rounded-full bg-primary" />Taxi to the runway. We'll take care of the rest.</p>
          <h1 className="mt-5 max-w-4xl text-5xl font-semibold leading-tight md:text-7xl">
            Smooth<span className="text-primary">Sky</span>
          </h1>
          <p className="mt-6 max-w-lg text-lg text-foreground">
            A free career mod and persistent aviation world for Microsoft Flight Simulator 2020/2024 and X-Plane 12, where every flight pays its way and every decision counts. You decide how to fly, how to grow and how deeply you want to take part.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            {/* CR-140: one way in for new players; existing players use "Sign in" in the header */}
            {betaRequests && !home
              ? <Button asChild size="lg"><Link to="/request-access">{JOIN_LABEL}</Link></Button>
              : <Button asChild size="lg"><Link to={home ?? "/auth"}>Enter Flight Deck</Link></Button>}
            <Button asChild size="lg" variant="outline"><a href="#film">Watch the film · 2:50</a></Button>
          </div>
          </div>
        </section>

        <section aria-label="Live world telemetry" className="border-y border-border bg-panel py-6">
          <div className="mx-auto max-w-[1320px] px-6 md:px-8">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2"><p className="readout text-xs uppercase text-amber">World traffic board</p><span className="readout text-[10px] uppercase text-muted-foreground">Persistent aviation world</span></div>
          <dl className="grid grid-cols-2 gap-6 md:grid-cols-4">
            {stats.map((s) => (
              <div key={s.label} className="flex items-center gap-3">
                <s.icon className="h-5 w-5 shrink-0 text-primary" />
                <div>
                  <dd className="text-lg text-primary md:text-2xl"><FidsReadout value={s.value} /></dd>
                  <dt className="mt-2 text-[10px] uppercase text-muted-foreground">{s.label}</dt>
                </div>
              </div>
            ))}
          </dl>
          </div>
        </section>

        <div className="mx-auto max-w-[1320px] px-6 md:px-8">
        <section id="film" aria-labelledby="film-title" className="mt-14 grid scroll-mt-8 items-center gap-8 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:gap-12">
          <IntroVideo />
          <div>
            <p className="readout text-xs uppercase text-amber">What is SmoothSky</p>
            <h2 id="film-title" className="mt-2 text-3xl font-semibold leading-tight md:text-4xl">You land.<br /><span className="text-primary">Then what?</span></h2>
            <p className="mt-4 text-muted-foreground">One real flight from Bardufoss to Alta, and everything that follows once it counts: the money, the aircraft, the other airlines and the world you share with them.</p>
            <a href={YOUTUBE_CHANNEL_URL} target="_blank" rel="noopener noreferrer" className="mt-5 inline-flex items-center gap-1.5 text-sm text-primary hover:text-amber"><Youtube className="h-4 w-4" aria-hidden="true" />SmoothSky on YouTube ↗</a>
          </div>
        </section>

        <section aria-labelledby="crisis-title" className="instrument mt-16 grid items-center gap-7 border-destructive/50 p-6 md:p-8 lg:grid-cols-2">
          <div>
            <p className="readout flex items-center gap-2 text-xs uppercase text-destructive"><Siren className="h-4 w-4" />Live crisis · only in SmoothSky</p>
            <h2 id="crisis-title" className="mt-2 text-2xl font-semibold md:text-3xl">When the real world shakes, SmoothSky responds</h2>
            <p className="mt-3 text-muted-foreground">Real earthquakes, wildfires, volcanic eruptions and storms reported by USGS and NASA EONET become relief and MEDEVAC missions near the actual event. A wildfire calls for small bush aircraft; a major quake builds a whole airlift, with heavy freight relayed through regional gateways by several airlines.</p>
          </div>
          <dl className="grid grid-cols-2 gap-3">
            {crisisFacts.map((c) => (
              <div key={c.k} className="rounded-md border border-border p-4">
                <dt className="readout text-[11px] uppercase text-amber">{c.k}</dt>
                <dd className="mt-1.5 text-sm">{c.v}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="no-grind" className="mt-20 scroll-mt-8">
          <div className="grid items-end gap-6 lg:grid-cols-2 lg:gap-14">
            <div>
              <p className="readout text-xs uppercase text-amber">Design principle</p>
              <h2 className="mt-2 text-4xl font-semibold leading-tight md:text-5xl">No grind.<br /><span className="text-primary">Real stakes.</span></h2>
            </div>
            <p className="text-lg text-muted-foreground">Most career add-ons stretch playtime with weeks of empty hops and hour gates. SmoothSky cuts that part out and keeps the part worth playing: decisions with consequences. Getting in is easy. Running a profitable airline in a world you share with everyone else is not.</p>
          </div>
          <div className="mt-10 grid gap-4 lg:grid-cols-2">
            <article className="instrument p-6 md:p-7">
              <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-3.5"><h3 className="text-2xl font-semibold text-primary">Easy to start</h3><span className="readout text-[11px] uppercase text-muted-foreground">No grind</span></div>
              <LineList items={easy} />
            </article>
            <article className="instrument p-6 md:p-7">
              <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-3.5"><h3 className="text-2xl font-semibold text-amber">Hard to master</h3><span className="readout text-[11px] uppercase text-muted-foreground">Real stakes</span></div>
              <LineList items={hard} />
            </article>
          </div>
        </section>

        <section id="world" className="mt-20 scroll-mt-8">
          <p className="readout text-xs uppercase text-amber">One shared world</p>
          <h2 className="mt-2 text-3xl font-semibold md:text-4xl">Everything you fly changes the map for everyone</h2>
          <p className="mt-3 max-w-3xl text-muted-foreground">Every airline draws from the same airport fuel tanks, passenger pools and freight stock. Busy routes empty and recover, small fields run dry, quiet regions pay a premium. Planning around that is half of good dispatching.</p>
          <div className="mt-8 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {world.map((w) => (
              <article key={w.code} className="instrument p-6">
                <div className="flex items-center justify-between border-b border-border pb-3"><span className="readout flex items-center gap-2 text-[11px] uppercase text-primary"><w.icon className="h-4 w-4" />{w.code}</span><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber" /></div>
                <h3 className="mt-4 text-lg font-semibold">{w.title}</h3>
                <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
                  {w.points.map((x) => <li key={x} className="flex gap-2"><span className="text-amber">›</span>{x}</li>)}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <section id="first-flight" className="mt-20 scroll-mt-8">
          <p className="readout text-xs uppercase text-amber">Checklist</p>
          <h2 className="mt-2 text-3xl font-semibold md:text-4xl">From sign-up to first PIREP</h2>
          <HowToStartVideo className="mt-8 max-w-4xl" />
          <ol className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {steps.map((s, i) => (
              <li key={s.title} className="instrument flex flex-col gap-2.5 p-5">
                <span className="readout flex h-8 w-8 items-center justify-center rounded-sm border border-primary/50 text-primary">{i + 1}</span>
                <strong className="font-semibold">{s.title}</strong>
                <span className="text-sm text-muted-foreground">{s.body}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="mt-20 flex flex-wrap gap-4">
          <div className="instrument min-w-0 flex-[2_1_560px] p-8">
            <h2 className="text-2xl font-semibold md:text-3xl">Your airline is waiting on the apron</h2>
            <p className="mt-3 max-w-xl text-muted-foreground">Bring your simulator, pick a career path and fly your first paid leg.</p>
            {betaRequests && !home
              ? <Button asChild size="lg" className="mt-6"><Link to="/request-access">{JOIN_LABEL}</Link></Button>
              : <Button asChild size="lg" className="mt-6"><Link to={home ?? "/auth"}>Enter Flight Deck</Link></Button>}
          </div>
          <div className="instrument min-w-0 flex-[1_1_300px] p-8">
            <p className="readout text-xs uppercase text-amber">Community</p>
            <h3 className="mt-2 text-xl font-semibold">Fly with us on Discord</h3>
            <p className="mt-2 text-sm text-muted-foreground">Find a relay partner, join an airline roster, report a bug or suggest the next feature.</p>
            <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
            <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-primary hover:text-amber"><DiscordIcon className="h-4 w-4" />Join the Discord ↗</a>
            <a href={YOUTUBE_CHANNEL_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-primary hover:text-amber"><Youtube className="h-4 w-4" aria-hidden="true" />Watch on YouTube ↗</a>
            </div>
          </div>
        </section>
        <footer className="readout mt-16 flex flex-wrap justify-between gap-3 border-t border-border pt-5 text-xs text-muted-foreground"><span>SmoothSky · Persistent Aviation World</span><span>MSFS 2020 / 2024 · X-Plane 12</span><span>Company · Career · Flight</span>{donationsEnabled ? <a href={KOFI_URL} target="_blank" rel="noopener noreferrer" className="hover:text-amber">Free to fly · Support on Ko-fi ↗</a> : <span>Free to fly</span>}</footer>
        <LegalFooter className="mt-3 border-t-0 pt-0" />
        </div>
      </main>
    </div>
  );
}
