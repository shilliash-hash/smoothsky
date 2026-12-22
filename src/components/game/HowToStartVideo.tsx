import { useRef, useState } from "react";
import { Play } from "lucide-react";
import { howToStartVideoUrl, VIDEO_LANGUAGES, type VideoLanguage } from "@/lib/how-to-start-video";

/** CR-104: "How to start in SmoothSky". Only the poster loads with the page; the film is requested after Play. */
export function HowToStartVideo({ className = "" }: { className?: string }) {
  const [language, setLanguage] = useState<VideoLanguage>("en");
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const resumeAt = useRef(0);

  function choose(next: VideoLanguage) {
    if (next === language) return;
    resumeAt.current = video.current?.currentTime ?? 0; // both versions have the same timing
    setFailed(false);
    setLanguage(next);
  }

  return (
    <figure className={className}>
      <div className="relative aspect-video overflow-hidden rounded-sm border border-border bg-panel">
        {playing && !failed ? (
          <video key={language} ref={video} src={howToStartVideoUrl(language)} poster="/how-to-start-poster.webp" controls autoPlay playsInline
            aria-label="How to start in SmoothSky" className="h-full w-full"
            onLoadedMetadata={(e) => { if (resumeAt.current > 0) e.currentTarget.currentTime = resumeAt.current; }}
            onError={() => setFailed(true)} />
        ) : (
          <button type="button" onClick={() => { setFailed(false); setPlaying(true); }} aria-label="Play the film: How to start in SmoothSky"
            className="group h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
            <img src="/how-to-start-poster.webp" alt="" width={1280} height={720} loading="lazy" decoding="async" className="h-full w-full object-cover" />
            <span className="absolute bottom-4 left-4 flex items-center gap-2.5 rounded-sm bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground group-hover:brightness-110">
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />{failed ? "Try again" : "Watch the film"} · 1:35
            </span>
          </button>
        )}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span role={failed ? "alert" : undefined}>{failed ? "The film could not load. Check your connection and try again." : "From career path to your first PIREP. No sound."}</span>
        <span role="group" aria-label="Film version" className="flex gap-2">
          {VIDEO_LANGUAGES.map((l) => (
            <button key={l.value} type="button" aria-pressed={language === l.value} lang={l.value} onClick={() => choose(l.value)}
              className={`rounded-sm border px-3 py-1 text-xs transition-colors ${language === l.value ? "border-primary/60 bg-primary/10 text-primary" : "border-border hover:border-primary/40 hover:text-foreground"}`}>{l.label}</button>
          ))}
        </span>
      </figcaption>
    </figure>
  );
}
