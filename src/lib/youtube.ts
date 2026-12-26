// CR-109: the SmoothSky YouTube channel and the "What is SmoothSky" film. A new film = a new id here, nothing else.
export const YOUTUBE_CHANNEL_URL = "https://www.youtube.com/channel/UCUjgQFh2YQ-nrdXGXlguyvA";
export const INTRO_VIDEO_ID = "I15-CcYNjuo";
export const INTRO_VIDEO_URL = `https://www.youtube.com/watch?v=${INTRO_VIDEO_ID}`;
/** Privacy-enhanced player. Only ever loaded after a click on Play (see the Cookies notice). */
export const INTRO_VIDEO_EMBED_URL = `https://www.youtube-nocookie.com/embed/${INTRO_VIDEO_ID}`;

/** schema.org data, so that search engines can show the film with the landing page. */
export const introVideoJsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: "SmoothSky: a career and community mod for MSFS and X-Plane",
  description: "What SmoothSky is: one persistent aviation world for Microsoft Flight Simulator and X-Plane 12, with airlines, freelancers, shared fuel and passengers, relay freight and real-world crisis missions.",
  thumbnailUrl: "https://smoothsky.net/what-is-smoothsky-poster.webp",
  uploadDate: "2026-12-26T00:00:00+01:00",
  duration: "PT2M50S",
  url: INTRO_VIDEO_URL,
  embedUrl: INTRO_VIDEO_EMBED_URL,
  publisher: { "@type": "Organization", name: "SmoothSky", url: "https://smoothsky.net", sameAs: [YOUTUBE_CHANNEL_URL] },
});
