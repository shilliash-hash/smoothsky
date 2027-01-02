import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getCareer, getPilotProfile } from "@/lib/pilot.functions";
import { acarsOnline } from "@/lib/acars-status";
import { Info, LogOut, Shield, User } from "lucide-react";
import { adminAccessQuery } from "@/lib/admin";
import { adminAttentionQuery, attentionLabel, attentionTotal } from "@/lib/admin-attention";
import { companyQuery } from "@/lib/game";
import { isFreelancer } from "@/lib/freelancer";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Logo } from "./Logo";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SupporterBadge, SupportLink } from "./SupporterBadge";
import { MaintenanceBanner } from "./MaintenanceBanner";
import { recruitmentDot } from "@/lib/recruitment";
import { allianceColumns, allianceDot, showAllianceNav } from "@/lib/alliances";
import { LegalFooter } from "@/components/legal/LegalFooter";
import { LegalReacceptDialog } from "@/components/legal/LegalReacceptDialog";

export function AppShell({
  children,
  company: suppliedCompany,
}: {
  children: ReactNode;
  company?: { icao_code: string; name: string; is_supporter?: boolean; recruit_pending?: number | null; pilot_alerts?: number | null; alliance_pending?: number | null; alliance_notice?: string | null } | null;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: ownCompany } = useQuery({ ...companyQuery, enabled: suppliedCompany === undefined });
  const company = suppliedCompany === undefined ? ownCompany : suppliedCompany;
  // Authorization comes from user_roles, never from company ownership.
  const { data: isAdmin } = useQuery(adminAccessQuery);
  // CR-91: counts of things waiting for an admin; runs only for admins, staleTime 5 min, no polling.
  const { data: attention } = useQuery({ ...adminAttentionQuery, enabled: isAdmin === true });
  const attentionCount = attentionTotal(attention);
  const loadPilot = useServerFn(getPilotProfile);
  const { data: pilot } = useQuery({ queryKey: ["pilot-profile"], queryFn: () => loadPilot(), staleTime: 15 * 60_000, refetchInterval: false });
  const [now, setNow] = useState(0);
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, []);
  const online = acarsOnline(pilot?.lastSeen, now);
  // CR-58: columns already loaded by these two queries; no extra request and no polling.
  const dot = recruitmentDot(pilot?.recruitUnseen, company?.recruit_pending, company?.pilot_alerts);
  // CR-81: the same company row (columns alliance_pending / alliance_notice) — no extra request, no polling.
  const alliance = allianceColumns(company);
  // CR-97: business_type comes with the same company row. Freelancers have no bases or alliances, but fly for airlines.
  const freelancer = isFreelancer(company);
  const allianceNav = !freelancer && showAllianceNav({ isAdmin, pending: alliance.pending, notice: alliance.notice });
  const allianceBadge = allianceDot(alliance.pending, alliance.notice);
  // CR-143: a confirmed account without a career must always see the way back to /onboarding. Shared ["career"] cache, read only without a company.
  const loadCareer = useServerFn(getCareer);
  const hasOwnPrompt = useRouterState({ select: st => /^\/(onboarding|profile)/.test(st.location.pathname) }); // /profile highlights its own "Choose career" button
  const { data: career } = useQuery({ queryKey: ["career"], queryFn: () => loadCareer(), enabled: company === null && !hasOwnPrompt, staleTime: 15 * 60_000 });
  const needsCareer = company === null && !hasOwnPrompt && career !== undefined && !career.career_role;
  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }
  return (
    <div className="deck-surface relative min-h-screen">
      <header className="relative z-10 border-b border-border bg-card">
        <div className="mx-auto flex max-w-[1600px] min-[2200px]:max-w-[1920px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3 sm:gap-6">
            <Logo />
            {company && (
              <nav className="flex flex-wrap gap-4 text-sm">
                <Link
                  to="/dashboard"
                  className="text-muted-foreground hover:text-foreground"
                  activeProps={{ className: "text-primary" }}
                >
                  Dashboard
                </Link>
                <Link to="/finances" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Finances</Link>
                <Link
                  to="/market"
                  className="text-muted-foreground hover:text-foreground"
                  activeProps={{ className: "text-primary" }}
                >
                  Aircraft market
                </Link>
                <Link
                  to="/dispatch"
                  className="text-muted-foreground hover:text-foreground"
                  activeProps={{ className: "text-primary" }}
                >
                  Dispatch
                </Link>
                <Link
                  to="/radar"
                  className="text-muted-foreground hover:text-foreground"
                  activeProps={{ className: "text-primary" }}
                >
                  Radar
                </Link>
                {freelancer ? <Link to="/crew" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Crew ops</Link> : <Link to="/bases" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Bases</Link>}
                <Link to="/missions" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Missions</Link>
                <Link to="/logbook" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Logbook</Link>
                <Link to="/leaderboard" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Leaderboard</Link>
                {allianceNav && <Link to="/alliances" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Alliances{allianceBadge > 0 && <span aria-label={`${allianceBadge} alliance update(s)`} className="ml-1 inline-block h-2 w-2 rounded-full bg-amber align-middle" />}</Link>}
              </nav>
            )}
            {!company && (
              <nav className="flex flex-wrap gap-4 text-sm">
                <Link to="/profile" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Profile</Link>
                <Link to="/crew" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Crew ops</Link>
                <Link to="/used-market" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Used market</Link>
                <Link to="/missions" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Missions</Link>
                <Link to="/leaderboard" className="text-muted-foreground hover:text-foreground" activeProps={{ className: "text-primary" }}>Leaderboard</Link>
              </nav>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild variant="ghost" size="sm">
                  <Link to="/guide" aria-label="Pilot's Guide" className="text-muted-foreground" activeProps={{ className: "bg-primary/10 text-primary" }}>
                    <Info className="h-4 w-4" /><span className="ml-1.5 hidden sm:inline">Pilot's Guide</span>
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Pilot's Guide</TooltipContent>
            </Tooltip>
            {/* Badge from the already-loaded company row; link shown once that row is known (no flash while loading). */}
            {company?.is_supporter ? <SupporterBadge /> : company !== undefined && <SupportLink />}
            {isAdmin && (
              <Button asChild variant="ghost" size="sm">
                <Link to="/admin">
                  <Shield className="h-3.5 w-3.5" />
                  <span className="readout text-xs">ADMIN</span>
                  {attentionCount > 0 && <span aria-label={`${attentionCount} admin item(s) waiting`} title={(attention ?? []).map(i => `${i.count} ${i.label}`).join(" · ")} className="ml-0.5 rounded-full bg-destructive px-1.5 text-[10px] leading-4 text-destructive-foreground">{attentionLabel(attentionCount)}</span>}
                </Link>
              </Button>
            )}
            <Link to="/profile" title={`Pilot profile · ACARS ${online ? "online" : "offline"}`} className="readout flex items-center gap-1.5 rounded-sm border border-amber/40 px-2 py-0.5 text-xs text-amber hover:bg-amber/10" activeProps={{ className: "bg-amber/10" }}>
              <span aria-label={online ? "ACARS online" : "ACARS offline"} className={`h-2 w-2 rounded-full ${online ? "animate-pulse bg-primary" : "bg-muted-foreground/50"}`} />
              <User className="h-3.5 w-3.5" /><span>Pilot profile</span>
              {dot > 0 && <span aria-label={`${dot} recruitment update${dot === 1 ? "" : "s"}`} className="ml-0.5 rounded-full bg-destructive px-1.5 text-[10px] leading-4 text-destructive-foreground">{dot}</span>}
            </Link>
            <Button variant="ghost" size="sm" onClick={signOut}>
              <LogOut className="h-4 w-4" /> Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="deck-content mx-auto max-w-[1600px] min-[2200px]:max-w-[1920px] px-4 py-8 sm:px-6 lg:px-8">
        {/* CR-86: re-accept modal + deletion banner; one cached legal_status read (staleTime 1 h, no polling). */}
        <LegalReacceptDialog />
        {/* CR-147: maintenance notice from the shared site settings cache. */}
        <MaintenanceBanner className="mb-6" />
        {needsCareer && (
          <div role="status" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-amber/50 bg-amber/10 px-4 py-3">
            <p className="text-sm"><b className="text-amber">One step left: choose your career.</b> Own an airline, freelance or fly as a pilot. You can look around first, but you need a career to fly.</p>
            <Button asChild size="sm"><Link to="/onboarding">Choose career</Link></Button>
          </div>
        )}
        {children}
        <LegalFooter className="mt-12" />
      </main>
    </div>
  );
}
