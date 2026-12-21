import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Heart } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { displayTerminology } from "@/lib/display-terminology";
import { adminSiteSettingsQuery } from "@/lib/site-settings";
import { setSiteSetting } from "@/lib/site-settings.functions";
import { KOFI_URL } from "@/lib/support";

/** CR-88: Admin → Site & system → Donations. Mounted only while the tab is open; one read, staleTime 60 s, no polling. */
export function AdminDonations() {
  const { data, isPending, isError } = useQuery(adminSiteSettingsQuery);
  const qc = useQueryClient();
  const save = useServerFn(setSiteSetting);
  const [busy, setBusy] = useState(false);
  const row = data?.["donations_enabled"];
  const enabled = row?.value === true;
  async function toggle(next: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      await save({ data: { key: "donations_enabled", value: next } });
      await Promise.all([qc.invalidateQueries({ queryKey: ["admin-site-settings"] }), qc.invalidateQueries({ queryKey: ["site-settings"] })]);
      toast.success(next ? "Donation link is now visible" : "Donation link is now hidden");
    } catch (e) {
      toast.error(e instanceof Error ? displayTerminology(e.message) : "Save failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <h2 className="border-b border-border pb-3 text-xl font-semibold">Donations (CR-88)</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Shows or hides the Ko-fi link everywhere: the top-bar “Support” button, the Pilot's Guide note and the landing page footer. Existing Supporter badges stay visible,
        nothing in the economy changes. Players with an open tab see the change within 10 minutes or after a reload.
      </p>
      {isError ? <p className="mt-4 text-sm text-amber">Settings could not be read. Run migration 0184 (docs/sql/0184_cr88_site_settings.sql) in Supabase, then reload.</p> : null}
      <div className="mt-4 flex items-center justify-between gap-4 rounded-sm border border-border p-4">
        <div className="flex items-center gap-3">
          <Heart className={`h-5 w-5 ${enabled ? "fill-current text-amber" : "text-muted-foreground"}`} aria-hidden="true" />
          <div>
            <label htmlFor="donations-enabled" className="text-sm font-medium">Show the donation link</label>
            <p className="mt-1 text-xs text-muted-foreground">
              Target: <a href={KOFI_URL} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-amber">{KOFI_URL}</a> (set in code: src/lib/support.ts)
            </p>
            {row?.updated_at ? <p className="mt-1 text-xs text-muted-foreground">Last changed {new Date(row.updated_at).toLocaleString()}</p> : null}
          </div>
        </div>
        <Switch id="donations-enabled" checked={enabled} disabled={busy || isPending || isError} onCheckedChange={toggle} />
      </div>
    </div>
  );
}
