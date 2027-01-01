import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Logo } from "@/components/game/Logo";
import { LegalFooter } from "@/components/legal/LegalFooter";
import { TurnstileWidget } from "@/components/game/TurnstileWidget";
import { BETA_HEARD, BETA_SIMS, BETA_TURNSTILE_ACTION, JOIN_LABEL, type BetaRequestStatus } from "@/lib/beta-request";
import { usePublicSiteSettings } from "@/lib/site-settings";
import { LEGAL_OPERATOR } from "@/lib/legal";

// CR-90 (docs/sql/0185), CR-140: public join form. The account is created only after the admin approves the address (hook from CR-67).
export const Route = createFileRoute("/request-access")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): { ref?: string } => { const r = s["ref"]; return typeof r === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(r) ? { ref: r } : {}; },
  head: () => ({
    meta: [
      { title: `${JOIN_LABEL}: free career mode for MSFS and X-Plane` },
      { name: "description", content: "Join SmoothSky: leave your e-mail and Discord name. We open accounts in small groups and send you an invitation." },
      { name: "robots", content: "noindex, follow" },
    ],
  }),
  component: RequestAccess,
});

const SITE_KEY = (import.meta.env["VITE_TURNSTILE_SITE_KEY"] as string | undefined) ?? "";
const selectCls = "mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

function RequestAccess() {
  const { ref } = Route.useSearch();
  const { betaRequests, loaded } = usePublicSiteSettings();
  const [email, setEmail] = useState(""); const [discord, setDiscord] = useState(""); const [sim, setSim] = useState(""); const [heard, setHeard] = useState(""); const [detail, setDetail] = useState("");
  const [message, setMessage] = useState(""); const [website, setWebsite] = useState(""); const [agreed, setAgreed] = useState(false); const [onDiscord, setOnDiscord] = useState(false);
  const [token, setToken] = useState<string | null>(null); const [tsError, setTsError] = useState(false); const [resetKey, setResetKey] = useState(0);
  const [busy, setBusy] = useState(false); const [result, setResult] = useState<BetaRequestStatus | null>(null); const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(Date.now());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || busy) return;
    setBusy(true); setProblem(null);
    const heardText = [heard, detail.trim()].filter(Boolean).join(" — ").slice(0, 200);
    try {
      const res = await fetch("/api/public/beta-request", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, discord, sim: sim || undefined, heard: heardText || undefined, ref, message: message.trim() || undefined, token, website, elapsedMs: Date.now() - started.current }),
      });
      const j = (await res.json().catch(() => null)) as { status?: BetaRequestStatus } | null;
      const status = j?.status ?? "error";
      if (status === "ok" || status === "closed" || status === "off") setResult(status);
      else {
        setProblem(status === "limited" ? "Too many requests from your network. Please try again tomorrow." : status === "invalid" ? "Please check the e-mail address, your Discord name and the security check, then try again." : "Something went wrong. Please try again in a moment.");
        setToken(null); setResetKey((k) => k + 1);
      }
    } catch { setProblem("Network error. Please try again."); setToken(null); setResetKey((k) => k + 1); }
    finally { setBusy(false); }
  }

  const closedNote = <p className="text-sm text-muted-foreground">New accounts are not open right now. Join our <a className="text-primary hover:underline" href={LEGAL_OPERATOR.discord} target="_blank" rel="noopener noreferrer">Discord</a> to hear when they open.</p>;
  return (
    <div className="grid min-h-screen place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="instrument p-6">
          {result === "ok" ? (
            <div className="space-y-3 text-center">
              <p className="readout text-xs uppercase text-amber">You are in the queue</p>
              <h2 className="text-xl font-semibold">Thank you</h2>
              <p className="text-sm text-muted-foreground">We open accounts in small groups every day. When it is your turn, we e-mail an invitation to <span className="text-foreground">{email}</span>. Then create your account with exactly that address. If many pilots join at once, it can take a few days.</p>
              <p className="text-sm text-muted-foreground">Signing up once is enough: sending the form again does not move you up the queue.</p>
              <p className="text-sm text-muted-foreground">Have you said hello on our <a className="text-primary hover:underline" href={LEGAL_OPERATOR.discord} target="_blank" rel="noopener noreferrer">Discord</a> yet? Do it while you wait: we open accounts only for pilots who are there. You also download SmoothSky ACARS there.</p>
            </div>
          ) : result === "closed" ? (
            <div className="space-y-3 text-center"><h2 className="text-xl font-semibold">The queue is full for now</h2><p className="text-sm text-muted-foreground">Please try again in a few days, or join our Discord.</p></div>
          ) : !loaded ? <p className="text-sm text-muted-foreground">Loading…</p> : !betaRequests || result === "off" ? closedNote : (
            <form onSubmit={submit} className="space-y-4">
              <div><h2 className="text-xl font-semibold">{JOIN_LABEL}</h2><p className="mt-1 text-sm text-muted-foreground">SmoothSky is free. We open accounts by hand, in small groups, so that everyone gets help with the first flight. Tell us where to send your invitation.</p></div>
              {/* CR-111: Discord is a condition of joining, said before the form is sent */}
              <div className="space-y-2 rounded-md border border-amber/50 p-3 text-sm">
                <p className="font-semibold text-amber">Before you send this: join Discord and say hello</p>
                <p className="text-muted-foreground">We open accounts only for people who have joined our Discord server and introduced themselves there. SmoothSky is one shared world, so we like to know who flies in it: tell us in a sentence or two what you fly. Discord is also where you get SmoothSky ACARS, the desktop app that tracks your flights, as well as help and news. We write in English there; simple English is fine.</p>
                <Button asChild size="sm" variant="outline"><a href={LEGAL_OPERATOR.discord} target="_blank" rel="noopener noreferrer">Join our Discord</a></Button>
              </div>
              <div className="space-y-1"><Label htmlFor="ra-email">E-mail</Label><Input id="ra-email" type="email" required maxLength={254} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor="ra-discord">Your Discord name</Label><Input id="ra-discord" required minLength={2} maxLength={40} autoComplete="off" placeholder="The name we see on our server" value={discord} onChange={(e) => setDiscord(e.target.value)} /></div>
              <div><Label htmlFor="ra-sim">Simulator</Label>
                <select id="ra-sim" className={selectCls} value={sim} onChange={(e) => setSim(e.target.value)}><option value="">Choose…</option>{BETA_SIMS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></div>
              <div><Label htmlFor="ra-heard">How did you hear about SmoothSky?</Label>
                <select id="ra-heard" className={selectCls} value={heard} onChange={(e) => setHeard(e.target.value)}><option value="">Choose…</option>{BETA_HEARD.map((h) => <option key={h} value={h}>{h}</option>)}</select>
                <Input className="mt-2" maxLength={120} placeholder="Details (optional): which channel, who" value={detail} onChange={(e) => setDetail(e.target.value)} /></div>
              <div><Label htmlFor="ra-msg">About you (optional)</Label><Textarea id="ra-msg" className="mt-1" maxLength={500} rows={3} placeholder="How you fly, what you hope to do in SmoothSky" value={message} onChange={(e) => setMessage(e.target.value)} /></div>
              <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden"><label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label></div>
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <Checkbox checked={onDiscord} onCheckedChange={(v) => setOnDiscord(v === true)} className="mt-0.5" aria-label="I have joined the SmoothSky Discord server and said hello" />
                <span>I have joined the SmoothSky Discord server and said hello there. I understand that my account will not be opened without it.</span>
              </label>
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <Checkbox checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} className="mt-0.5" aria-label="I have read the Privacy Policy" />
                <span>I have read the <Link to="/privacy" target="_blank" className="text-primary hover:underline">Privacy Policy</Link>: my e-mail, Discord name, answers and a hashed IP address are used only to handle my sign-up.</span>
              </label>
              {SITE_KEY ? <TurnstileWidget siteKey={SITE_KEY} action={BETA_TURNSTILE_ACTION} onToken={setToken} onError={() => setTsError(true)} resetKey={resetKey} /> : <p role="alert" className="text-sm text-destructive">The security check is not configured.</p>}
              {tsError && <p role="alert" className="text-sm text-destructive">The security check could not load. Disable blockers for this page and reload.</p>}
              {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
              <Button type="submit" className="w-full" disabled={busy || !agreed || !onDiscord || !token || !email || discord.trim().length < 2}>{busy ? "Sending…" : JOIN_LABEL}</Button>
            </form>
          )}
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground"><Link to="/" className="hover:text-primary">← Back</Link> · <Link to="/auth" search={{ create: true }} className="hover:text-primary">Got your invitation? Create account</Link></p>
        <LegalFooter className="mt-6" />
      </div>
    </div>
  );
}
