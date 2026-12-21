import { BriefcaseBusiness } from "lucide-react";
import { BIZ_HUB_HINT } from "@/lib/biz-hubs";

/** CR-95: marks a business-aviation hub. `label` adds the words "Biz hub"; `paper` is for the Dashboard cork-board notes. */
export function BizHubIcon({ label = false, paper = false }: { label?: boolean; paper?: boolean }) {
  const tone = paper ? "text-[#6b3d00]" : "text-amber";
  if (!label) return <span role="img" aria-label={BIZ_HUB_HINT} title={BIZ_HUB_HINT} className={`inline-flex shrink-0 ${tone}`}><BriefcaseBusiness className="h-3.5 w-3.5" /></span>;
  return (
    <span title={BIZ_HUB_HINT} className={`readout inline-flex shrink-0 items-center gap-1 self-center whitespace-nowrap rounded-sm border border-amber/60 px-1 text-[10px] font-normal uppercase leading-4 ${tone}`}>
      <BriefcaseBusiness aria-hidden="true" className="h-3 w-3" />Biz hub
    </span>
  );
}
