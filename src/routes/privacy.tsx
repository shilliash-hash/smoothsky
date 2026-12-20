import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, legalHead } from "@/components/legal/LegalPage";
import { PrivacyContent } from "@/components/legal/content";
import { LEGAL_VERSIONS } from "@/lib/legal";

// CR-86: static public page (no reads). Text: src/components/legal/content.tsx.
export const Route = createFileRoute("/privacy")({
  head: () => legalHead("Privacy Policy", "How SmoothSky processes personal data under GDPR, your rights, and what happens when you delete your account.", "/privacy"),
  component: () => <LegalPage title="Privacy Policy" updated={LEGAL_VERSIONS.privacy}><PrivacyContent /></LegalPage>,
});
