import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Download, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { cancelAccountDeletion, executeMyAccountDeletion, exportMyData, requestAccountDeletion } from "@/lib/legal.functions";
import { fmtUtc, legalStatusQuery, LEGAL_OPERATOR } from "@/lib/legal";

/**
 * CR-86: Pilot profile -> Privacy & data. Reuses the cached legal_status() (no extra read on mount).
 * Export: one RPC on click (SQL limits it to once per 24 h). Delete: request -> 7-day grace -> anonymisation.
 */
export function PrivacyPanel() {
  const qc = useQueryClient();
  const { data: status } = useQuery(legalStatusQuery);
  const doExport = useServerFn(exportMyData);
  const doRequest = useServerFn(requestAccountDeletion);
  const doCancel = useServerFn(cancelAccountDeletion);
  const doExecute = useServerFn(executeMyAccountDeletion);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const deletion = status?.deletion ?? null;
  const due = deletion ? new Date(deletion.scheduled_for).getTime() <= Date.now() : false;

  async function run(key: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message.replace(/^[A-Z_]+: /, "") : "Action failed"); }
    finally { setBusy(null); }
  }
  const refresh = () => qc.invalidateQueries({ queryKey: legalStatusQuery.queryKey });

  const download = () => run("export", async () => {
    const json = await doExport();
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `smoothsky-data-${new Date().toISOString().slice(0, 10)}.json` });
    a.click(); URL.revokeObjectURL(url);
    toast.success("Your data export is downloading");
  });

  return (
    <div id="privacy" className="instrument mt-6 scroll-mt-24 p-5">
      <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Privacy & data</p>
      <div className="mt-3 grid gap-6 lg:grid-cols-2">
        <div>
          <p className="text-sm font-medium">Download my data</p>
          <p className="mt-1 text-xs text-muted-foreground">A JSON file with your account, airline, flights, ledgers, applications and consents. Once per 24 hours. Full flight telemetry on request at {LEGAL_OPERATOR.email}.</p>
          <Button className="mt-3" variant="outline" size="sm" disabled={busy !== null} onClick={() => void download()}><Download className="h-4 w-4" /> {busy === "export" ? "Preparing…" : "Download my data"}</Button>
          <p className="mt-3 text-xs text-muted-foreground">Accepted: Terms {status?.accepted.terms ?? "—"} · Privacy {status?.accepted.privacy ?? "—"} · <Link to="/privacy" className="text-primary hover:underline">Privacy Policy</Link></p>
        </div>
        <div>
          <p className="text-sm font-medium text-destructive">Delete my account</p>
          {!deletion && <>
            <p className="mt-1 text-xs text-muted-foreground">After a 7-day grace period your sign-in, e-mail, callsign and messages are removed and your airline becomes an anonymous “Closed airline” and both you and it disappear from all leaderboards. Settled flights and ledgers stay without your identity so other players’ results stay correct. Smooth Coins are not refunded. Finish or cancel active flights first.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Input aria-label="Type DELETE to confirm" placeholder="Type DELETE" value={confirm} onChange={e => setConfirm(e.target.value)} className="w-40" />
              <Button variant="destructive" size="sm" disabled={confirm !== "DELETE" || busy !== null}
                onClick={() => void run("request", async () => { await doRequest({ data: { confirmation: "DELETE" } }); setConfirm(""); await refresh(); toast.success("Deletion scheduled. You can cancel it for 7 days."); })}>
                <Trash2 className="h-4 w-4" /> Schedule deletion
              </Button>
            </div>
          </>}
          {deletion && <>
            <p className="mt-1 text-sm">Scheduled for <b>{fmtUtc(deletion.scheduled_for)}</b> (requested {fmtUtc(deletion.requested_at)}).</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" disabled={busy !== null} onClick={() => void run("cancel", async () => { await doCancel(); await refresh(); toast.success("Deletion cancelled"); })}>Keep my account</Button>
              {due && <>
                <Input aria-label="Type DELETE to confirm" placeholder="Type DELETE" value={confirm} onChange={e => setConfirm(e.target.value)} className="w-40" />
                <Button variant="destructive" size="sm" disabled={confirm !== "DELETE" || busy !== null}
                  onClick={() => void run("execute", async () => { await doExecute({ data: { confirmation: "DELETE" } }); qc.clear(); await supabase.auth.signOut(); window.location.assign("/"); })}>
                  Delete now
                </Button>
              </>}
            </div>
            {!due && <p className="mt-2 text-xs text-muted-foreground">The administrator completes due deletions; you can also finish it here once the date has passed.</p>}
          </>}
        </div>
      </div>
    </div>
  );
}
