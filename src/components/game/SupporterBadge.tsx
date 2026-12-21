import { Link } from "@tanstack/react-router";
import { Heart } from "lucide-react";
import { KOFI_URL } from "@/lib/support";
import { useDonationsEnabled } from "@/lib/site-settings";

export function SupporterBadge() {
  return <span title="SmoothSky Supporter" className="inline-flex items-center gap-1 text-xs font-medium text-amber"><Heart className="h-3.5 w-3.5 fill-current" aria-hidden="true" />Supporter</span>;
}

/** Discreet link to Ko-fi for players without the badge. Static: no query, no polling. */
export function SupportLink() {
  const enabled = useDonationsEnabled(); // CR-88: Admin → Site & system → Donations (fail-closed)
  if (!enabled) return null;
  return <a href={KOFI_URL} target="_blank" rel="noopener noreferrer" title="SmoothSky is free. Support it on Ko-fi: voluntary, no gameplay advantage. Airline owners get a Supporter badge."
    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-amber"><Heart className="h-3.5 w-3.5" aria-hidden="true" />Support</a>;
}

/** Same terms link used next to the Ko-fi note in the Guide. */
export function SupportTermsLink() {
  return <Link to="/supporter-terms" className="text-primary hover:text-amber">terms and refunds</Link>;
}
