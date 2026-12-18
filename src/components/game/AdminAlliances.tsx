import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminBetaSet, adminDisband, allianceAdminKey, fetchAdminAlliances } from "@/lib/alliances";
import { isUuid } from "@/lib/league-seasons";

/** CR-81: Admin → Alliances. Mounted only while the tab is open; one read, staleTime 60 s, no polling. The master switch is
 *  economy_config.alliances_enabled (Economy tab / SQL); testers are added here by user id. */
export function AdminAlliances() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: allianceAdminKey, queryFn: fetchAdminAlliances, staleTime: 60_000, refetchOnWindowFocus: false, refetchInterval: false });
  const [user, setUser] = useState(""); const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>, msg: string) {
    if (busy) return; setBusy(true);
    try { await fn(); toast.success(msg); await qc.invalidateQueries({ queryKey: allianceAdminKey }); } catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); } finally { setBusy(false); }
  }
  const d = q.data;
  return <div className="space-y-5">
    <p className="text-sm text-muted-foreground">Alliances are {d?.enabled ? "OPEN for everyone" : "closed: only admins and the beta testers below see them"}. {d ? `${d.beta_users} beta tester(s).` : ""} Set <code>economy_config.alliances_enabled</code> to <code>true</code> at launch.</p>
    <div className="flex max-w-xl flex-wrap gap-2">
      <Input aria-label="Tester user id" placeholder="Tester user id (uuid)" value={user} onChange={e => setUser(e.target.value)} className="min-w-64 flex-1" />
      <Button disabled={busy || !isUuid(user)} onClick={() => run(() => adminBetaSet(user.trim(), true), "Tester added")}>Add tester</Button>
      <Button variant="outline" disabled={busy || !isUuid(user)} onClick={() => run(() => adminBetaSet(user.trim(), false), "Tester removed")}>Remove</Button>
    </div>
    <div className="overflow-x-auto border-y border-border">
      <table className="w-full min-w-[520px] text-left text-sm"><thead className="bg-panel text-muted-foreground"><tr><th className="p-3">Alliance</th><th className="p-3 text-right">Members</th><th className="p-3">Founded</th><th className="p-3" /></tr></thead>
        <tbody>{(d?.alliances ?? []).map(a => <tr key={a.id} className="border-t border-border"><td className="p-3"><span className="readout text-primary">[{a.tag}]</span> {a.name}</td><td className="readout p-3 text-right">{a.members}</td>
          <td className="readout p-3 text-xs">{a.created_at.slice(0, 10)}</td>
          <td className="p-3 text-right"><Button size="sm" variant="outline" disabled={busy || !reason.trim()} title={reason.trim() ? "" : "Type a reason below first"} onClick={() => run(() => adminDisband(a.id, reason.trim()), "Alliance dissolved")}>Dissolve</Button></td></tr>)}</tbody></table>
      {d && d.alliances.length === 0 && <p className="py-6 text-center text-muted-foreground">No alliances yet.</p>}
    </div>
    <Input aria-label="Reason for admin actions" placeholder="Reason for dissolving (required, logged)" value={reason} onChange={e => setReason(e.target.value)} className="max-w-xl" />
  </div>;
}
