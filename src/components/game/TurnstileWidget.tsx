import { useEffect, useRef } from "react";

// CR-90: Cloudflare Turnstile, loaded only on the pages that need it (never on the game screens).
type TurnstileApi = {
  render: (el: HTMLElement, o: { sitekey: string; action: string; callback: (t: string) => void; "expired-callback": () => void; "error-callback": () => void }) => string;
  reset: (id?: string) => void; remove: (id: string) => void;
};
declare global { interface Window { turnstile?: TurnstileApi } }
const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

function loadScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.turnstile) return resolve();
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SRC}"]`);
    const s = existing ?? Object.assign(document.createElement("script"), { src: SRC, async: true, defer: true });
    s.addEventListener("load", () => resolve(), { once: true });
    s.addEventListener("error", () => reject(new Error("Turnstile failed to load")), { once: true });
    if (!existing) document.head.appendChild(s);
  });
}

/** `resetKey` changes -> the widget is reset (a token is single-use). */
export function TurnstileWidget({ siteKey, action, onToken, onError, resetKey }: { siteKey: string; action: string; onToken: (t: string | null) => void; onError: () => void; resetKey: number }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  const cb = useRef({ onToken, onError }); cb.current = { onToken, onError };
  useEffect(() => {
    let dead = false;
    loadScript().then(() => {
      if (dead || !box.current || !window.turnstile || id.current) return;
      id.current = window.turnstile.render(box.current, {
        sitekey: siteKey, action,
        callback: (t) => cb.current.onToken(t), "expired-callback": () => cb.current.onToken(null), "error-callback": () => cb.current.onError(),
      });
    }).catch(() => cb.current.onError());
    return () => { dead = true; if (id.current && window.turnstile) { window.turnstile.remove(id.current); id.current = null; } };
  }, [siteKey, action]);
  useEffect(() => { if (resetKey > 0 && id.current && window.turnstile) { cb.current.onToken(null); window.turnstile.reset(id.current); } }, [resetKey]);
  return <div ref={box} className="min-h-[65px]" />;
}
