import { createFileRoute } from "@tanstack/react-router";
import { serveFlightCardImage } from "@/lib/flight-card-serve.server";

/** CR-87: the 1200x630 PNG of a flight card (`/og/<slug>.png?v=<version>`), rendered once from the frozen snapshot and kept in R2 + edge cache. */
export const Route = createFileRoute("/og/$slug")({
  server: { handlers: { GET: async ({ request, params }) => serveFlightCardImage(request, params.slug) } },
});
