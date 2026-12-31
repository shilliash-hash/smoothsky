import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { GUIDE_FILMS, type GuideFilm } from "@/lib/guide-films";

/** CR-139: one film. The poster is ours; nothing is requested from Google before Play. */
function GuideFilmCard({ film }: { film: GuideFilm }) {
  const [playing, setPlaying] = useState(false);
  return (
    <figure>
      <div className="relative aspect-video overflow-hidden rounded-sm border border-border bg-panel">
        {playing ? (
          // YouTube refuses playback without a referrer (error 153), so the policy is set here explicitly.
          <iframe src={`https://www.youtube-nocookie.com/embed/${film.youtubeId}?autoplay=1&rel=0`} title={film.title}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" className="h-full w-full border-0" />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label={`Play the film: ${film.title}`}
            className="group h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
            <img src={`/guide-films/${film.slug}.webp`} alt="" width={640} height={360} loading="lazy" decoding="async" className="h-full w-full object-cover" />
            <span className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-sm bg-primary text-primary-foreground group-hover:brightness-110">
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            </span>
          </button>
        )}
      </div>
      <figcaption className="mt-2 text-sm text-foreground">{film.title}</figcaption>
    </figure>
  );
}

/** The films of one chapter; renders nothing for a chapter without films. */
export function GuideFilms({ chapter, className = "" }: { chapter: string; className?: string }) {
  const films = GUIDE_FILMS.filter((f) => f.chapter === chapter);
  if (films.length === 0) return null;
  return (
    <section className={className} aria-label="Films for this chapter">
      <h3 className="readout text-xs uppercase tracking-wide text-amber">Watch</h3>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">{films.map((f) => <GuideFilmCard key={f.slug} film={f} />)}</div>
      <p className="mt-3 text-xs text-muted-foreground">
        Short films with music. Play loads a film from YouTube (Google); see <Link to="/cookies" className="underline underline-offset-2 hover:text-foreground">Cookies</Link>.
      </p>
    </section>
  );
}
