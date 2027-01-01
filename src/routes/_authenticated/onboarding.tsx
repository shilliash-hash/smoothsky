import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { companyQuery, economyQuery } from "@/lib/game";
import { useAirportDirectorySearch, type DirectoryAirport } from "@/lib/airport-directory";
import { formatCr, isValidCompanyCode, normalizeCompanyCode } from "@/lib/rules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AppShell } from "@/components/game/AppShell";
import { useServerFn } from "@tanstack/react-start";
import { choosePilotCareer, getCareer } from "@/lib/pilot.functions";
import { freelancerQuery } from "@/lib/freelancer";
import { startFreelancer } from "@/lib/freelancer.functions";

export const Route = createFileRoute("/_authenticated/onboarding")({
  beforeLoad: async ({ context }) => {
    const c = await context.queryClient.fetchQuery(companyQuery);
    if (c) throw redirect({ to: "/dashboard" });
  },
  head: () => ({ meta: [{ title: "Create your airline — SmoothSky" }, { name: "description", content: "Choose your airline name, ICAO code and home airport in SmoothSky." }, { property: "og:title", content: "Create your airline — SmoothSky" }, { property: "og:description", content: "Choose your airline name, ICAO code and home airport in SmoothSky." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" }] }),
  component: Onboarding,
});

function Onboarding() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: economy } = useQuery(economyQuery);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [available, setAvailable] = useState<boolean | null>(null);
  const [search, setSearch] = useState("");
  const { data: airports = [], isFetching: airportsLoading } = useAirportDirectorySearch(search);
  const [homeAirport, setHomeAirport] = useState<DirectoryAirport | null>(null);
  const home = homeAirport?.icao ?? null;
  const [busy, setBusy] = useState(false);
  const careerFn = useServerFn(getCareer);
  const pilotFn = useServerFn(choosePilotCareer);
  const { data: career, isLoading: careerLoading } = useQuery({ queryKey: ["career"], queryFn: () => careerFn() });
  const [mode, setMode] = useState<"choose" | "airline" | "pilot" | "freelancer">("choose");
  const freelanceFn = useServerFn(startFreelancer);
  const { data: freelance, isLoading: freelanceLoading } = useQuery(freelancerQuery);
  const canFreelance = freelance?.can_start === true;
  const [callsign, setCallsign] = useState("");
  // CR-97: existing pilots choose between a freelancer start and an airline; without the freelancer start nothing changes.
  const pilotOnly = career?.career_role === "PILOT_ONLY";
  useEffect(() => { if (pilotOnly && !freelanceLoading && !canFreelance) setMode("airline"); }, [pilotOnly, freelanceLoading, canFreelance]);
  useEffect(() => { if (career?.callsign) setCallsign(c => c || career.callsign!); }, [career?.callsign]);

  useEffect(() => {
    setAvailable(null);
    if (!isValidCompanyCode(code)) return;
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc("is_company_code_available", { p_code: normalizeCompanyCode(code) });
      setAvailable(!!data);
    }, 300);
    return () => clearTimeout(t);
  }, [code]);

  const ready = name.trim().length >= 3 && isValidCompanyCode(code) && available && home;

  async function submitPilot() {
    if (!home) return;
    setBusy(true);
    try { await pilotFn({ data: { callsign: callsign.trim(), home } }); await qc.invalidateQueries(); toast.success("Pilot career started with 0 SC. Find a roster contract in your profile."); navigate({ to: "/profile" }); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Unable to start career"); }
    finally { setBusy(false); }
  }

  async function submitFreelancer() {
    if (!home) return;
    setBusy(true);
    try { await freelanceFn({ data: { callsign: callsign.trim(), home } }); await qc.invalidateQueries(); toast.success(`Freelancer career started with ${formatCr(freelance?.start_capital ?? 0)}. Rent your first aircraft.`); navigate({ to: "/market" }); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Unable to start career"); }
    finally { setBusy(false); }
  }

  async function submit() {
    if (mode === "freelancer") return submitFreelancer();
    if (mode === "pilot") return submitPilot();
    if (!ready || !home) return;
    setBusy(true);
    const { error } = await supabase.rpc("create_company", { p_name: name.trim(), p_icao_code: normalizeCompanyCode(code), p_home_base: home });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    await qc.invalidateQueries();
    toast.success(`Airline created. Starting balance: ${formatCr(Number(economy?.['starting_capital'] ?? 50000))}.`);
    navigate({ to: "/dashboard" });
  }

  if (mode === "choose" && !careerLoading && !(pilotOnly && !canFreelance)) return (
    <AppShell>
      <p className="readout text-xs uppercase text-amber">Pre-flight · Career path</p>
      <h1 className="mt-2 text-3xl font-semibold">How do you want to fly?</h1>
      <div className={`mt-8 grid gap-6 md:grid-cols-2 ${canFreelance && !pilotOnly ? "lg:grid-cols-3" : ""}`}>
        <button type="button" onClick={() => setMode("airline")} className="instrument p-6 text-left hover:border-primary">
          <p className="readout text-xs uppercase text-primary">Entrepreneur</p>
          <p className="mt-2 text-xl font-semibold">Airline owner</p>
          <p className="mt-2 text-sm text-muted-foreground">Found an airline with {formatCr(Number(economy?.['starting_capital'] ?? 30000))} starting capital, lease or buy aircraft, open bases and hire pilots.</p>
        </button>
        {canFreelance && <button type="button" onClick={() => setMode("freelancer")} className="instrument p-6 text-left hover:border-primary">
          <p className="readout text-xs uppercase text-amber">Freelancer</p>
          <p className="mt-2 text-xl font-semibold">Pilot with own business</p>
          <p className="mt-2 text-sm text-muted-foreground">Start with {formatCr(freelance.start_capital)}, rent one small aircraft (Tier 1–{freelance.max_tier}) and fly on your own account. You can still fly for airlines and turn the business into an airline later.</p>
        </button>}
        {!pilotOnly && <button type="button" onClick={() => setMode("pilot")} className="instrument p-6 text-left hover:border-primary">
          <p className="readout text-xs uppercase text-amber">Pilot only</p>
          <p className="mt-2 text-xl font-semibold">Professional pilot</p>
          <p className="mt-2 text-sm text-muted-foreground">Start with 0 SC and earn commission flying for airlines as a roster pilot or freelancer. You can found your own airline later.</p>
        </button>}
      </div>
    </AppShell>
  );

  const personal = mode === "pilot" || mode === "freelancer";
  const pilotReady = /^[A-Za-z0-9 _.-]{3,24}$/.test(callsign.trim()) && !!home;
  return (
    <AppShell>
      <p className="readout text-xs uppercase text-amber">Pre-flight · {mode === "freelancer" ? "Freelancer registration" : mode === "pilot" ? "Pilot registration" : "Airline registration"}</p>
      <h1 className="mt-2 text-3xl font-semibold">{mode === "freelancer" ? "Start as a freelancer" : mode === "pilot" ? "Start your pilot career" : "Create your airline"}</h1>
      <p className="mt-2 text-muted-foreground">{mode === "freelancer" ? `You start with ${formatCr(freelance?.start_capital ?? 0)}. This start is available once per account.` : mode === "pilot" ? "Pilot-only careers start at 0 SC — no starting grant." : `Your starting capital is ${formatCr(Number(economy?.['starting_capital'] ?? 30000))}. Invest it wisely.`}{(!pilotOnly || canFreelance) && <button type="button" className="ml-2 text-primary underline" onClick={() => setMode("choose")}>Change path</button>}</p>
      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <div className="space-y-5 py-2">
          {personal ? <div className="space-y-2">
            <Label htmlFor="callsign">Pilot callsign (shown on the leaderboard)</Label>
            <Input id="callsign" maxLength={24} placeholder="e.g. Maverick" value={callsign} onChange={(e) => setCallsign(e.target.value)} />
          </div> : <>
          <div className="space-y-2">
            <Label htmlFor="name">Airline name</Label>
            <Input id="name" maxLength={60} placeholder="e.g. SmoothSky Regional" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="code">Company ICAO code (3 or 4 letters)</Label>
            <div className="flex items-center gap-3">
              <Input id="code" maxLength={4} className="readout w-28 text-lg uppercase" placeholder="SSO" value={code} onChange={(e) => setCode(e.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase())} />
              {isValidCompanyCode(code) && available === true && <span className="flex items-center gap-1 text-sm text-success"><Check className="h-4 w-4" /> Available</span>}
              {available === false && <span className="flex items-center gap-1 text-sm text-destructive"><X className="h-4 w-4" /> Not available</span>}
            </div>
          </div>
          </>}
          <div className="rounded-sm border border-border p-4">
            <p className="readout text-xs uppercase text-muted-foreground">{personal ? "Starting airport" : "Home base"}</p>
            {homeAirport ? (
              <p className="mt-1"><span className="readout text-primary">{homeAirport.icao}</span> · {homeAirport.name}, {homeAirport.city}</p>
            ) : <p className="mt-1 text-sm text-muted-foreground">Choose an airport.</p>}
          </div>
          <Button className="w-full" size="lg" disabled={(personal ? !pilotReady : !ready) || busy} onClick={submit}>{mode === "freelancer" ? "Start freelancer career" : mode === "pilot" ? "Start pilot career" : "Register airline"}</Button>
        </div>
        <div className="flex min-w-0 flex-col py-2">
          <Label htmlFor="apt">Search airports (ICAO, city, country)</Label>
          <Input id="apt" className="mt-2" placeholder="EPWA, Krakow, Norway…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <ul className="mt-3 max-h-96 flex-1 overflow-y-auto">
            {search.trim().length < 2 && <li className="px-2 py-3 text-sm text-muted-foreground">Type at least 2 characters to search the worldwide airport directory.</li>}
            {search.trim().length >= 2 && airportsLoading && <li className="px-2 py-3 text-sm text-muted-foreground">Searching airports…</li>}
            {search.trim().length >= 2 && !airportsLoading && airports.length === 0 && <li className="px-2 py-3 text-sm text-muted-foreground">No matching airports.</li>}
            {airports.map((a) => (
              <li key={a.icao}>
                <Button type="button" variant="ghost" aria-pressed={home === a.icao} onClick={() => setHomeAirport(a)} className={`flex h-auto w-full items-center gap-3 rounded-sm px-2 py-2 text-left text-sm font-normal hover:bg-accent ${home === a.icao ? "bg-accent text-primary" : ""}`}>
                  <span className="readout w-12 text-primary">{a.icao}</span>
                  <span className="min-w-0 flex-1 whitespace-normal">{a.name}</span>
                  <span className="max-w-28 whitespace-normal text-right text-xs text-muted-foreground">{a.city}, {a.country}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </AppShell>
  );
}
