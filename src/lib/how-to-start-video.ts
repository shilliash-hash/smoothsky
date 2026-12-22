// CR-104: onboarding film on a public R2 bucket behind its own domain (Cloudflare cache, no Supabase egress, no Worker).
// Files are cached under their name: publish a new cut as -v3 and change VERSION, never overwrite a file.
const BASE = "https://media.smoothsky.net/onboarding";
const VERSION = "v2";

export type VideoLanguage = "en" | "pl";
export const VIDEO_LANGUAGES: { value: VideoLanguage; label: string }[] = [
  { value: "en", label: "English" },
  { value: "pl", label: "Polskie napisy" },
];
export const howToStartVideoUrl = (language: VideoLanguage) => `${BASE}/how-to-start-${language}-${VERSION}.mp4`;
