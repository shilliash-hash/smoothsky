import { Siren } from "lucide-react";

/** CR-47: red marker for missions generated from a real-world event (USGS / NASA EONET). */
export function CrisisBadge({ tag }: { tag: string }) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2">
      <span className="readout inline-flex items-center gap-1 rounded-sm border border-destructive/60 bg-destructive/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-destructive">
        <Siren className="h-3 w-3" aria-hidden="true" />
        Live crisis · Real-world event
      </span>
      <span className="readout text-xs text-destructive">{tag}</span>
    </span>
  );
}
