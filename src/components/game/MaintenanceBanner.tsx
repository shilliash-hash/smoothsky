import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Construction } from "lucide-react";
import { Button } from "@/components/ui/button";
import { siteSettingsQuery } from "@/lib/site-settings";
import { maintenanceText, rememberedNotice, rememberNotice, type MaintenanceNotice } from "@/lib/system-maintenance";

/** CR-147: the notice itself, without any request. */
export function MaintenanceNoticeBar({ notice, now, onCheck, checking, className = "" }: { notice: MaintenanceNotice; now: number; onCheck?: () => void; checking?: boolean; className?: string }) {
  const text = maintenanceText(notice, now);
  return (
    <div role="status" className={`flex flex-wrap items-center justify-between gap-3 rounded-sm border border-amber/50 bg-amber/10 px-4 py-3 text-left ${className}`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Construction className="mt-0.5 h-5 w-5 shrink-0 text-amber" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold text-amber">{text.title}</p>
          {notice.message ? <p className="mt-1 break-words text-sm text-foreground">{notice.message}</p> : null}
          <p className="mt-1 text-sm text-muted-foreground">{text.body}</p>
        </div>
      </div>
      {onCheck && text.phase !== "planned" ? <Button size="sm" variant="outline" disabled={checking} onClick={onCheck}>Check again</Button> : null}
    </div>
  );
}

/** Reads the shared site settings cache (the same request as the Support link): no extra read, no polling. */
export function MaintenanceBanner({ className }: { className?: string }) {
  const { data, isPending, isFetching, refetch } = useQuery(siteSettingsQuery);
  const [now, setNow] = useState(0); // 0 until mounted: the landing page is rendered on the server
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []); // clock only, no network
  const known = data?.maintenance;
  useEffect(() => { rememberNotice(known); }, [known]);
  if (!now || isPending) return null;
  const notice = known === undefined ? rememberedNotice(now) : known;
  return notice ? <MaintenanceNoticeBar notice={notice} now={now} onCheck={() => void refetch()} checking={isFetching} {...(className ? { className } : {})} /> : null;
}
