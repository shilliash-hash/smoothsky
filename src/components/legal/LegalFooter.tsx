import { Link } from "@tanstack/react-router";
import { YOUTUBE_CHANNEL_URL } from "@/lib/youtube";
import { LEGAL_LINKS, LEGAL_OPERATOR } from "@/lib/legal";

/** CR-86: static footer with the legal links. No reads. Used by the landing page, /auth, legal pages and AppShell. */
export function LegalFooter({ className = "" }: { className?: string }) {
  return (
    <footer className={`readout flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-[11px] text-muted-foreground ${className}`}>
      <span>© {new Date().getUTCFullYear()} SmoothSky · free to play · Smooth Coins have no monetary value</span>
      <nav aria-label="Legal" className="flex flex-wrap gap-4">
        {LEGAL_LINKS.map(l => <Link key={l.to} to={l.to} className="hover:text-primary">{l.label}</Link>)}
        <a href={`mailto:${LEGAL_OPERATOR.email}`} className="hover:text-primary">Contact</a>
        <a href={YOUTUBE_CHANNEL_URL} target="_blank" rel="noopener noreferrer" className="hover:text-primary">YouTube</a>
      </nav>
    </footer>
  );
}
