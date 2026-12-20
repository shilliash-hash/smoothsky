import { useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { acceptLegal } from "@/lib/legal.functions";
import { fmtUtc, legalStatusQuery, type LegalDoc } from "@/lib/legal";

const NAMES: Record<LegalDoc, { label: string; to: "/terms" | "/privacy" }> = {
  terms: { label: "Terms of Service", to: "/terms" },
  privacy: { label: "Privacy Policy", to: "/privacy" },
};

/**
 * CR-86: mounted once in AppShell. Reads legal_status() (staleTime 1 h, no polling, no focus refetch).
 * Shows a blocking clickwrap only when a document version requiring acceptance is newer than the user's acceptance,
 * and a slim banner while an account deletion is scheduled.
 */
export function LegalReacceptDialog() {
  const qc = useQueryClient();
  const accept = useServerFn(acceptLegal);
  const { data } = useQuery(legalStatusQuery);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const needs = data?.needs ?? [];
  // On /profile the dialog stays closed so "Privacy & data" (export / delete account) is reachable without accepting.
  const onProfile = useRouterState({ select: st => st.location.pathname.startsWith("/profile") });

  async function submit() {
    if (!checked || busy) return;
    setBusy(true);
    try {
      const status = await accept({ data: { docs: needs } });
      qc.setQueryData(legalStatusQuery.queryKey, status as never);
      toast.success("Thanks — accepted");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save"); }
    finally { setBusy(false); }
  }

  return <>
    {data?.deletion && (
      <div role="status" className="mb-4 flex flex-wrap items-center gap-2 rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
        <AlertTriangle className="h-4 w-4 text-destructive" />
        <span>Your account is scheduled for deletion on <b>{fmtUtc(data.deletion.scheduled_for)}</b>.</span>
        <Link to="/profile" hash="privacy" className="text-primary hover:underline">Cancel or review</Link>
      </div>
    )}
    <Dialog open={needs.length > 0 && !onProfile}>
      <DialogContent className="max-w-lg [&>button]:hidden" onEscapeKeyDown={e => e.preventDefault()} onInteractOutside={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Updated {needs.map(d => NAMES[d].label).join(" and ")}</DialogTitle>
          <DialogDescription>Please review the changes to keep playing.</DialogDescription>
        </DialogHeader>
        <ul className="space-y-2 text-sm">{needs.map(d => <li key={d}>
          <Link to={NAMES[d].to} target="_blank" className="text-primary hover:underline">{NAMES[d].label}</Link>
          <span className="text-muted-foreground"> · version {data?.current[d]?.version}</span>
          {data?.current[d]?.summary && <p className="text-xs text-muted-foreground">{data.current[d]?.summary}</p>}
        </li>)}</ul>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={checked} onCheckedChange={v => setChecked(v === true)} className="mt-0.5" />
          <span>I have read and accept the {needs.map(d => NAMES[d].label).join(" and ")}.</span>
        </label>
        <p className="text-xs text-muted-foreground">If you do not agree, you can delete your account in Pilot profile → Privacy & data.</p>
        <div className="flex justify-end gap-2">
          <Button asChild variant="ghost"><Link to="/profile" hash="privacy">Privacy & data</Link></Button>
          <Button disabled={!checked || busy} onClick={() => void submit()}>Accept and continue</Button>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
