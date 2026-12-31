// CR-139: the short films of the Pilot's Guide (SmoothSky YouTube channel, "guide" playlist).
// A new film = one row here plus its poster in public/guide-films/<slug>.webp (640x360), nothing else.
export type GuideFilm = { slug: string; youtubeId: string; chapter: "operations" | "fbo" | "cargo"; title: string };

export const GUIDE_FILMS: readonly GuideFilm[] = [
  { slug: "maintenance", youtubeId: "wTaaeqNXcSs", chapter: "operations", title: "Maintenance explained" },
  { slug: "first-base", youtubeId: "FRi32ZUf8XE", chapter: "fbo", title: "Your first base" },
  { slug: "hub-connections", youtubeId: "ygE_c_Bn3I8", chapter: "fbo", title: "Hub Connections" },
  { slug: "connecting", youtubeId: "kJEjov93Rpk", chapter: "fbo", title: "Connecting passengers" },
  { slug: "where-to-fly", youtubeId: "iGiYmYAoQR4", chapter: "fbo", title: "Where to fly today" },
  { slug: "missions", youtubeId: "M6ZzczAzq0k", chapter: "cargo", title: "Missions" },
  { slug: "warehouse", youtubeId: "CheF5hvt4B8", chapter: "cargo", title: "Commodity warehouse" },
  { slug: "alliances", youtubeId: "Z3Afe_30TtA", chapter: "cargo", title: "Alliances" },
];
