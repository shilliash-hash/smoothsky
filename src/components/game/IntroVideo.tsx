import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { INTRO_VIDEO_EMBED_URL } from "@/lib/youtube";

/** CR-109: "What is SmoothSky" from YouTube. The poster is ours; nothing is requested from Google before Play. */
export function IntroVideo({ className = "" }: { className?: string }) {
  const [playing, setPlaying] = useState(false);
  return (
    <figure className={className}>
      <div className="relative aspect-video overflow-hidden rounded-sm border border-border bg-panel">
        {playing ? (
          // YouTube refuses playback without a referrer (error 153), so the policy is set here explicitly.
          <iframe src={`${INTRO_VIDEO_EMBED_URL}?autoplay=1&rel=0`} title="What is SmoothSky" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen referrerPolicy="strict-origin-when-cross-origin" className="h-full w-full border-0" />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label="Play the film: What is SmoothSky"
            className="group h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
            <img src="/what-is-smoothsky-poster.webp" alt="" width={1280} height={720} loading="lazy" decoding="async" className="h-full w-full object-cover" />
            <span className="absolute bottom-4 left-4 flex items-center gap-2.5 rounded-sm bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground group-hover:brightness-110">
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />Watch the film · 2:50
            </span>
          </button>
        )}
      </div>
      <figcaption className="mt-3 text-xs text-muted-foreground">
        With music. Play loads the film from YouTube (Google); see <Link to="/cookies" className="underline underline-offset-2 hover:text-foreground">Cookies</Link>.
      </figcaption>
    </figure>
  );
}
