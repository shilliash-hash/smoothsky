import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Diamond, Droplet, LocateFixed, Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { BizHubIcon } from "@/components/game/BizHubIcon";
import { formatCr } from "@/lib/rules";
import type { Quote } from "@/lib/operations";
import type { FlightMode } from "@/lib/flight-mode";
import { formatWeight, useUnitPreferences } from "@/lib/unit-preferences";
import { DISPATCH_GUIDE_KEY, DISPATCH_GUIDE_STEPS, guideStepBlock, parseDispatchGuide, placeGuideCard, reachableGuideStep, type Box, type CargoAdvice, type DispatchGuideStep } from "@/lib/dispatch-guide";

const PAD = 8;
const NARROW = 768;

export function useDispatchGuide() {
  // Off during SSR and the first paint; the stored choice is read after mount.
  const [on, setOn] = useState(false);
  useEffect(() => {
    try { setOn(parseDispatchGuide(localStorage.getItem(DISPATCH_GUIDE_KEY))); } catch { setOn(true); }
  }, []);
  const change = (next: boolean) => {
    setOn(next);
    try { localStorage.setItem(DISPATCH_GUIDE_KEY, next ? "on" : "off"); } catch { /* the choice lasts for this visit */ }
  };
  return [on, change] as const;
}

export function DispatchGuideToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-amber/60 bg-amber/10 px-3 text-amber hover:bg-amber/20" title="Step-by-step dispatch guide">
    <span className="readout text-xs font-semibold tracking-wider">GUIDE</span>
    <Switch checked={on} onCheckedChange={onChange} aria-label="Dispatch guide" />
    <span className="readout w-6 text-xs">{on ? "ON" : "OFF"}</span>
  </label>;
}

export type DispatchGuideContext = {
  aircraftId: string | null;
  aircraftLabel: string;
  originIcao: string;
  fleetAvailable: boolean;
  destination: string;
  boardMode: "board" | "adhoc";
  mode: FlightMode;
  isFreighter: boolean;
  isRental: boolean;
  quote: Quote | null;
  quoteError: string;
  cargo: CargoAdvice | null;
  webTest: boolean;
};

const Key = ({ children }: { children: ReactNode }) => <strong className="font-medium text-foreground">{children}</strong>;
const Live = ({ tone = "primary", children }: { tone?: "primary" | "amber"; children: ReactNode }) =>
  <p className={`border-l-2 px-2 py-1.5 ${tone === "amber" ? "border-amber bg-amber/10 text-amber" : "border-primary bg-primary/10 text-primary"}`}>{children}</p>;
const Sign = ({ icon, children }: { icon: ReactNode; children: ReactNode }) =>
  <li className="flex items-start gap-2"><span className="mt-0.5 flex w-20 shrink-0 justify-center">{icon}</span><span>{children}</span></li>;

function stepContent(step: DispatchGuideStep, c: DispatchGuideContext, weight: (kg: number) => string): { title: string; body: ReactNode } {
  const q = c.quote;
  switch (step) {
    case "aircraft": return { title: "Choose the aircraft you will fly", body: <>
      <p>Open the list and pick an aircraft. The flight starts at the airport where it is parked now: that is the ICAO at the end of each line.</p>
      {!c.fleetAvailable && <Live tone="amber">You have no free aircraft right now. Rent or lease one in the Aircraft market first.</Live>}
    </> };
    case "board": return { title: "Pick a route from the Route Board", body: <>
      <p>These are this hour's contracts for your aircraft. Click a line (or a pin on the map) to plan it. The two buttons change what the amounts mean:</p>
      <p><Key>Ⓢ Total Net</Key>: what the whole flight earns. Good when you fly once today.</p>
      <p><Key>Ⓢ/BH</Key>: earnings per block hour. Good for comparing a short hop with a long flight.</p>
      <p>Your own bases come first, then the best Ⓢ/BH.</p>
    </> };
    case "adhoc": return { title: "Or fly anywhere: Ad-hoc", body: <>
      <p>Nothing you like on the board? Open <Key>Ad-hoc / Custom ICAO</Key>, type the ICAO code of your destination and press <Key>Calculate route</Key>.</p>
      <p>The pricing is the same as on the board. Very short hops earn less.</p>
    </> };
    case "signals": return { title: "What the icons on a route mean", body: <>
      <ul className="space-y-1.5">
        <Sign icon={<Package className="h-4 w-4 text-primary" />}><Key>Industry Match</Key>: the destination needs what your departure airport exports. Cargo can pay a bonus.</Sign>
        <Sign icon={<Diamond className="h-4 w-4 text-amber" />}><Key>PAX Top Route</Key>: best passenger income, at least 15% ahead of the next route.</Sign>
        <Sign icon={<span className="flex gap-1"><Droplet className="h-4 w-4 text-primary" /><Droplet className="h-4 w-4 text-amber" /></span>}><Key>Fuel</Key>: green means cheaper here than there, so take extra. Amber means no fuel there for this aircraft.</Sign>
        <Sign icon={<BizHubIcon />}><Key>Biz hub</Key>: bizjet charters from Missions often go here.</Sign>
        <Sign icon={<span className="readout rounded-sm border border-primary/60 bg-primary/10 px-1 text-[10px] text-primary">REMOTE +%</span>}><Key>Isolated airport</Key>: tickets and cargo pay extra.</Sign>
        <Sign icon={<span className="readout rounded-sm border border-amber/60 bg-amber/10 px-1 text-center text-[10px] leading-3 text-amber">COMPANY NETWORK</span>}><Key>Your own base</Key>: HQ or FBO, with your FBO discounts.</Sign>
      </ul>
      {c.boardMode === "board" && <p>The buttons here filter the list by the same signs.</p>}
      {c.destination && <Live>Route selected: {c.originIcao} → {c.destination}. Next: load the aircraft.</Live>}
    </> };
    case "simbrief": return { title: "Import SimBrief (optional)", body: <>
      <p>Made a flight plan in SimBrief? Enter your username and import it. It fills in the flight number, route and fuel.</p>
      <p>The plan must depart from <Key>{c.originIcao || "the airport where the aircraft is"}</Key>. No SimBrief? Press Next.</p>
    </> };
    case "mode": return { title: "Flight number and flight type", body: <>
      <p>The flight number is ready; change it if you like.</p>
      {c.isFreighter
        ? <p>Leave the type on <Key>Freighter</Key> to earn money. <Key>Ferry</Key> only moves the empty aircraft to another airport.</p>
        : <p>Leave the type on <Key>Commercial</Key> to carry passengers and cargo. <Key>Ferry</Key> only moves the empty aircraft and earns nothing.</p>}
    </> };
    case "fuel": return { title: "Choose how much fuel to take", body: <>
      <p><Key>Min safe</Key>: the trip plus the legal reserve. No margin for wind or a go-around.</p>
      <p><Key>Comfort</Key>: extra reserve on top. A good default.</p>
      <p><Key>{c.isRental ? "Max load" : "Tanker max"}</Key>: as much as the aircraft can take with this load.</p>
      <p>Imported a SimBrief plan? Its fuel is already set here. Load the same amount in the simulator: see the <Key>Sim load</Key> line.</p>
      <Live tone="amber"><strong>Do not fly on fumes to save money.</strong> {c.isRental
        ? "Extra fuel costs nothing on a rental: you pay after landing, only for the fuel you burn."
        : "Unused fuel is not lost: it stays in the tanks for your next flight. You buy the uplift now, but the flight result counts only the fuel you burn."}</Live>
    </> };
    case "prices": {
      const m = q?.fuel_market;
      return { title: "Compare fuel prices at both airports", body: <>
        <p>Extra fuel stays in the tanks for your next flight, so buy it where it is cheaper. This is called tankering. More fuel leaves less weight for cargo.</p>
        {c.isRental ? <Live>This is a rental: leftover fuel stays with the aircraft, so extra fuel does not save money.</Live>
          : !m ? null
          : !m.destination_fuel_available ? <Live tone="amber">{m.destination_icao} has no fuel for this aircraft. Take enough for the next departure too.</Live>
          : m.tankering_savings_per_gal > 0 ? <Live>Cheaper here by about {m.tankering_savings_per_gal.toFixed(2)} SC/gal. Extra fuel can pay off.</Live>
          : <Live>Not cheaper here than at {m.destination_icao}. Take what this flight needs.</Live>}
      </> };
    }
    case "cargo": return { title: "Fill the hold with cargo", body: c.mode === "ferry"
      ? <p>A ferry flight is empty: no passengers, no cargo, no income. Go back and switch to {c.isFreighter ? "Freighter" : "Commercial"} to earn money.</p>
      : <>
        <p>{c.isFreighter ? "Cargo is all this aircraft earns on. Fill it as far as it goes." : <>Passengers are loaded for you, <Key>cargo is not</Key>. It flies under the cabin and is extra income on the same flight.</>}</p>
        <p>Press <Key>Auto-load best mix</Key> at the bottom of this panel, or drag the Cargo slider.</p>
        {c.cargo && (c.cargo.gain >= 1
          ? <Live tone="amber">Now {weight(c.cargo.cargoKg)} of cargo. Best mix: {c.isFreighter ? "" : `${c.cargo.bestPassengers} PAX + `}{weight(c.cargo.bestCargoKg)}. <strong>You would earn {formatCr(c.cargo.gain)} more.</strong></Live>
          : c.cargo.bestCargoKg === 0 ? <Live>No cargo fits this flight: the airport has none left or the weight limit is reached.</Live>
          : <Live>Well done: {weight(c.cargo.cargoKg)} of cargo on board. This is the best mix.</Live>)}
      </> };
    case "review": return { title: "Check the result", body: <>
      <p>Income is on top, costs below. The last line, <Key>contribution</Key>, is what the flight should bring in before weekly lease costs.</p>
      {q && (q.net < 0 && c.mode !== "ferry"
        ? <Live tone="amber">This flight would lose {formatCr(Math.abs(q.net))}. Change the load, the fuel or the route.</Live>
        : <Live>{q.passengers} PAX · {weight(q.cargo_kg ?? 0)} cargo · {formatCr(q.net)}</Live>)}
      {c.cargo && c.cargo.gain >= 1 && <Live tone="amber">You can still earn {formatCr(c.cargo.gain)} more with the best passenger and cargo mix. Go back one step.</Live>}
    </> };
    case "dispatch": return { title: "Dispatch, then fly", body: <>
      <p>Happy with the numbers? Press <Key>Dispatch {c.mode === "ferry" ? "ferry flight" : "flight"}</Key>. This fixes the price. Then:</p>
      {c.webTest ? <p>Start the test flight from the Dispatch page.</p> : <ol className="list-decimal space-y-1 pl-5">
        <li>In your simulator, load the <Key>same aircraft</Key> ({c.aircraftLabel}) on a stand at <Key>{c.originIcao}</Key>.</li>
        <li>Load the fuel you planned here.</li>
        <li>Open SmoothSky ACARS and press <Key>Connect &amp; Fetch Flight</Key>.</li>
        <li>Fly to <Key>{c.destination}</Key>, park, and send the PIREP. You are paid after that.</li>
      </ol>}
    </> };
  }
}

/** Bounding box of every visible element whose data-guide list contains the step. */
function measure(step: DispatchGuideStep): Box | null {
  let box: { t: number; l: number; r: number; b: number } | null = null;
  for (const el of document.querySelectorAll(`[data-guide~="${step}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    box = box ? { t: Math.min(box.t, r.top), l: Math.min(box.l, r.left), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) } : { t: r.top, l: r.left, r: r.right, b: r.bottom };
  }
  return box && { top: Math.round(box.t) - PAD, left: Math.round(box.l) - PAD, width: Math.round(box.r - box.l) + 2 * PAD, height: Math.round(box.b - box.t) + 2 * PAD };
}

const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

/** CR-108: spotlight and explanation card. The dimming lets every click through, so the page stays fully usable. */
export function DispatchGuide({ context, onClose }: { context: DispatchGuideContext; onClose: () => void }) {
  const hasAircraft = context.aircraftId !== null;
  const hasDestination = context.destination !== "";
  // A mission, radar or dashboard link may arrive with the aircraft and the route already chosen.
  const [index, setIndex] = useState(() => hasAircraft ? DISPATCH_GUIDE_STEPS.indexOf(hasDestination ? "simbrief" : "board") : 0);
  const current = reachableGuideStep(index, hasAircraft, hasDestination);
  const step = DISPATCH_GUIDE_STEPS[current] ?? "aircraft";
  const [units] = useUnitPreferences();
  const cardRef = useRef<HTMLElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [cardSize, setCardSize] = useState({ width: 360, height: 300 });

  const previousAircraft = useRef(context.aircraftId);
  useEffect(() => {
    // Choosing an aircraft is the whole first step, so the guide moves on by itself.
    if (context.aircraftId && context.aircraftId !== previousAircraft.current) setIndex(i => (i === 0 ? 1 : i));
    previousAircraft.current = context.aircraftId;
  }, [context.aircraftId]);

  const update = useCallback(() => {
    const next = measure(step);
    setBox(prev => (same(prev, next) ? prev : next));
    // clientWidth leaves out the scrollbar.
    const w = document.documentElement.clientWidth, h = window.innerHeight;
    setView(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    const card = cardRef.current;
    if (card) setCardSize(prev => (prev.width === card.offsetWidth && prev.height === card.offsetHeight ? prev : { width: card.offsetWidth, height: card.offsetHeight }));
  }, [step]);
  // Runs after every render: each state write above is skipped when nothing moved.
  useLayoutEffect(update);
  useEffect(() => {
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    if (cardRef.current) observer.observe(cardRef.current);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener("scroll", schedule, true); window.removeEventListener("resize", schedule); };
  }, [update]);

  const narrow = view.width > 0 && view.width < NARROW;
  const reveal = useCallback(() => {
    const target = measure(step);
    if (!target) return;
    const small = document.documentElement.clientWidth < NARROW;
    // On a phone the card covers the bottom of the screen; the target goes to the top.
    const room = window.innerHeight - (small ? cardRef.current?.offsetHeight ?? 0 : 0);
    const offset = small || target.height > room - 32 ? 16 : (room - target.height) / 2;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: window.scrollY + target.top - offset, behavior: reduced ? "auto" : "smooth" });
  }, [step]);
  const found = box !== null;
  useEffect(() => { if (found) reveal(); }, [found, reveal]);

  if (typeof document === "undefined") return null;
  const { title, body } = stepContent(step, context, kg => formatWeight(kg, units.weight));
  const block = guideStepBlock(current, hasAircraft, hasDestination);
  const last = current === DISPATCH_GUIDE_STEPS.length - 1;
  const offScreen = box !== null && view.height > 0 && (box.top + box.height < 40 || box.top > view.height - 40);
  const waiting = box === null && hasAircraft;
  const position = placeGuideCard(offScreen ? null : box, cardSize, view);
  return createPortal(<>
    {box && <div aria-hidden="true" data-testid="dispatch-guide-spotlight" className="pointer-events-none fixed z-40 rounded-md border-2 border-amber transition-[top,left,width,height] duration-200 motion-reduce:transition-none"
      style={{ ...box, boxShadow: "0 0 0 200vmax color-mix(in oklch, var(--background) 72%, transparent), 0 0 24px 2px color-mix(in oklch, var(--amber) 45%, transparent)" }} />}
    <section ref={cardRef} aria-label="Dispatch guide" className="fixed z-[45] flex flex-col border border-amber/60 bg-card text-sm shadow-2xl max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[48vh] max-md:border-x-0 max-md:border-b-0 md:max-h-[calc(100vh-24px)] md:w-[360px] md:rounded-md"
      style={narrow ? undefined : position}>
      <div className="h-1 shrink-0 bg-muted" aria-hidden="true"><div className="h-full bg-amber" style={{ width: `${((current + 1) / DISPATCH_GUIDE_STEPS.length) * 100}%` }} /></div>
      <div className="min-h-0 overflow-y-auto px-4 pb-2 pt-3" aria-live="polite">
        <p className="readout text-[10px] uppercase text-amber">Step {current + 1} of {DISPATCH_GUIDE_STEPS.length}</p>
        <h2 className="mt-1 text-base font-semibold">{title}</h2>
        <div className="mt-2 space-y-2 text-[13px] leading-relaxed text-muted-foreground">
          {body}
          {waiting && <Live tone="amber">{step === "signals" ? "The icons appear on the lines of the Route Board."
            : context.quoteError ? "This part opens when the route has an estimate. Read the message in the planning panel, or pick another route."
            : "Calculating the route…"}</Live>}
        </div>
      </div>
      <div className="shrink-0 border-t border-border px-4 py-3">
        {block && <p className="mb-2 text-xs text-amber">{block}</p>}
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" className="-ml-2 text-muted-foreground" onClick={onClose}>Turn off</Button>
          {offScreen && <Button size="sm" variant="ghost" className="text-amber" onClick={reveal}><LocateFixed className="h-3.5 w-3.5" />Show me</Button>}
          <span className="ml-auto flex gap-2">
            {current > 0 && <Button size="sm" variant="outline" onClick={() => setIndex(current - 1)}>Back</Button>}
            {!last && <Button size="sm" disabled={block !== null} onClick={() => setIndex(current + 1)}>Next</Button>}
          </span>
        </div>
      </div>
    </section>
  </>, document.body);
}
