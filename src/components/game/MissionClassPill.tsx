import { isMissionClass, MISSION_CLASSES } from "@/lib/missions";

/**
 * CR-71 mission category pill ("Regional - T5", "Cargo - T2-T3" …): which aircraft tiers may fly the offer.
 * Passenger pills are green, cargo pills amber; `paper` is the darker variant for the Dashboard cork-board notes.
 * Offers created before CR-71 have no pill and render nothing.
 */
export function MissionClassPill({ value, paper = false, className = "" }: { value: string | null | undefined; paper?: boolean; className?: string }) {
  if (!isMissionClass(value)) return null;
  const { label, cargo } = MISSION_CLASSES[value];
  const tone = paper
    ? cargo ? "border-[#8a5a00] text-[#6b3d00]" : "border-[#1f5c3f] text-[#174a32]"
    : cargo ? "border-amber/60 text-amber" : "border-primary/60 text-primary";
  return (
    <span className={`readout inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider ${tone} ${className}`}>
      {label}
    </span>
  );
}
