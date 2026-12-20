import { createFileRoute } from "@tanstack/react-router";
import { serveFlightCardPage } from "@/lib/flight-card-serve.server";

/** CR-87: public, cacheable, noindex page of a Shareable Flight Card (Open Graph tags → the link unfurls on Discord / Reddit / X). */
export const Route = createFileRoute("/f/$slug")({
  server: { handlers: { GET: async ({ request, params }) => serveFlightCardPage(request, params.slug) } },
});
