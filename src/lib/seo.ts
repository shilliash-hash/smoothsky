import { YOUTUBE_CHANNEL_URL } from "@/lib/youtube";

/** CR-130: one place for the public search and link-preview texts of the landing page. */
export const SITE_URL = "https://smoothsky.net/";
export const DISCORD_URL = "https://discord.gg/Ptepd4dVNF";
export const SEO_TITLE = "SmoothSky – Free Career Mod for MSFS 2020/2024 & X-Plane 12";
export const SEO_DESCRIPTION = "SmoothSky is a free career mod and persistent aviation world for MSFS 2020/2024 and X-Plane 12: shared airline economy, co-op relay freight, live ACARS.";
/** 1200x630 JPG in public/. After changing the picture, use a new file name: Discord, Facebook and X cache by URL. */
export const OG_IMAGE_URL = `${SITE_URL}og-cover.jpg`;

/**
 * schema.org graph of the landing page. WebSite gives Google the site name; Organization and sameAs tie the name to our own profiles
 * (there are other products called SmoothSky / Smooth Skies). Never add aggregateRating or review here without real, visible user reviews.
 */
export const siteJsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}#website`,
      name: "SmoothSky",
      alternateName: ["SmoothSky Career Mod", "smoothsky.net"],
      url: SITE_URL,
      inLanguage: "en",
      publisher: { "@id": `${SITE_URL}#organization` },
    },
    {
      "@type": "Organization",
      "@id": `${SITE_URL}#organization`,
      name: "SmoothSky",
      url: SITE_URL,
      logo: `${SITE_URL}smoothsky-aurora-logo.png`,
      sameAs: [YOUTUBE_CHANNEL_URL, DISCORD_URL],
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE_URL}#app`,
      name: "SmoothSky",
      url: SITE_URL,
      image: OG_IMAGE_URL,
      applicationCategory: "GameApplication",
      operatingSystem: "Windows, macOS",
      description: "Free career mod and persistent aviation world for Microsoft Flight Simulator (MSFS 2020/2024) and X-Plane 12.",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      publisher: { "@id": `${SITE_URL}#organization` },
    },
  ],
});
