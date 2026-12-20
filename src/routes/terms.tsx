import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, legalHead } from "@/components/legal/LegalPage";
import { TermsContent } from "@/components/legal/content";
import { LEGAL_VERSIONS } from "@/lib/legal";

// CR-86: static public page (no reads). Text: src/components/legal/content.tsx.
export const Route = createFileRoute("/terms")({
  head: () => legalHead("Terms of Service", "The rules for playing SmoothSky: accounts, fair play, Smooth Coins, complaints.", "/terms"),
  component: () => <LegalPage title="Terms of Service" updated={LEGAL_VERSIONS.terms}><TermsContent /></LegalPage>,
});
