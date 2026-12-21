import { Link } from "@tanstack/react-router";

// CR-89: route-trace mark (inline SVG, no network request) + the existing wordmark.
export function LogoMark({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={className}>
      <path d="M24 5H13.5a5.5 5.5 0 0 0 0 11h5a5.5 5.5 0 0 1 0 11H8" className="stroke-primary" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="24" cy="5" r="2.6" className="fill-background stroke-primary" strokeWidth="1.8" />
      <circle cx="8" cy="27" r="2.8" className="fill-amber" />
    </svg>
  );
}

export function Logo({ to = "/" }: { to?: "/" | "/dashboard" }) {
  return (
    <Link to={to} className="flex items-center gap-2.5 text-2xl font-bold tracking-tight">
      <LogoMark />
      <span><span className="text-foreground">Smooth</span><span className="text-primary">Sky</span></span>
    </Link>
  );
}
