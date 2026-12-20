import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/game/Logo";
import { LegalFooter } from "./LegalFooter";

/** CR-86: public, static legal page shell (no reads, SSR-friendly, indexable). */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="min-h-screen px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-center justify-between"><Logo /><Link to="/" className="text-xs text-muted-foreground hover:text-primary">← Home</Link></div>
        <article className="instrument mt-8 p-6 sm:p-8">
          <p className="readout text-xs uppercase text-amber">Legal</p>
          <h1 className="mt-2 text-3xl font-semibold">{title}</h1>
          <p className="mt-1 text-xs text-muted-foreground">Last updated {updated}</p>
          {children}
        </article>
        <LegalFooter className="mt-8" />
      </div>
    </div>
  );
}

export function legalHead(title: string, description: string, path: string) {
  return {
    meta: [
      { title: `${title} — SmoothSky` },
      { name: "description", content: description },
      { property: "og:title", content: `${title} — SmoothSky` },
      { property: "og:description", content: description },
      { property: "og:type", content: "website" },
      { property: "og:url", content: `https://smoothsky.net${path}` },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: `https://smoothsky.net${path}` }],
  };
}
