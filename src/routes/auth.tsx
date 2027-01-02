import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Logo } from "@/components/game/Logo";
// Google sign-in is hidden while accounts are approved by hand: the /~oauth broker is not served by the Worker (404) and OAuth accounts would bypass the admin approval gate.
import { accountHome } from "@/lib/account-home";
import { Checkbox } from "@/components/ui/checkbox";
import { LegalFooter } from "@/components/legal/LegalFooter";
import { LEGAL_OPERATOR, signupLegalMetadata } from "@/lib/legal";
import { JOIN_LABEL } from "@/lib/beta-request";
import { usePublicSiteSettings } from "@/lib/site-settings";
import { MaintenanceBanner } from "@/components/game/MaintenanceBanner";
import { TurnstileWidget } from "@/components/game/TurnstileWidget";
import { AUTH_TURNSTILE_ACTION, authErrorMessage, captchaReady } from "@/lib/auth-captcha";

const SITE_KEY = (import.meta.env["VITE_TURNSTILE_SITE_KEY"] as string | undefined) ?? "";

export const Route = createFileRoute("/auth")({
  ssr: false,
  // CR-90: the invitation e-mail links to /auth?email=<approved address>
  // CR-140: /auth?create=true opens "Create account" for a player who has an invitation but not the link
  validateSearch: (s: Record<string, unknown>): { email?: string; create?: true } => {
    const e = s["email"], c = s["create"];
    return {
      ...(typeof e === "string" && e.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(e) ? { email: e } : {}),
      ...(c === true || c === "true" || c === 1 ? { create: true as const } : {}),
    };
  },
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (data.session) throw redirect({ to: await accountHome(data.session.user.id) });
  },
  head: () => ({
    meta: [
      { title: "Sign in — SmoothSky" },
      { name: "description", content: "Sign in or create an account to manage your airline in SmoothSky." },
      { property: "og:title", content: "Sign in — SmoothSky" },
      { property: "og:description", content: "Access your SmoothSky airline operations center." },
      { property: "og:type", content: "website" },
      { name: "robots", content: "noindex, follow" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const { email: invitedEmail, create } = Route.useSearch();
  const { betaRequests, loaded } = usePublicSiteSettings();
  // CR-140: new players start with the join form, so "Create account" shows only with an invitation (or when the join form is off).
  const [invited, setInvited] = useState(!!invitedEmail || create === true);
  const [tab, setTab] = useState<"signin" | "signup">(invited ? "signup" : "signin");
  const showCreate = invited || (loaded && !betaRequests);
  const [email, setEmail] = useState(invitedEmail ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [agreed, setAgreed] = useState(false);
  // CR-112: one Turnstile widget for sign-in, sign-up and password reset. Supabase Auth verifies the token (single use), not our Worker.
  const [token, setToken] = useState<string | null>(null);
  const [captchaFailed, setCaptchaFailed] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const ready = captchaReady({ siteKey: SITE_KEY, token, failed: captchaFailed });
  const captcha = token ? { captchaToken: token } : {};
  const onToken = useCallback((t: string | null) => { setToken(t); if (t) setCaptchaFailed(false); }, []);
  const renewToken = () => { setToken(null); setResetKey((k) => k + 1); };

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_e, session) => {
      if (session) void accountHome(session.user.id)
        .then((to) => navigate({ to, replace: true }))
        .catch(() => toast.error("Unable to open your account. Please try again."));
    });
    return () => data.subscription.unsubscribe();
  }, [navigate]);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password, options: captcha });
    setBusy(false);
    if (error) { renewToken(); toast.error(authErrorMessage(error)); }
  }

  async function signUp(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (!agreed) { toast.error("Please accept the Terms and the Privacy Policy"); return; }
    setBusy(true);
    const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/auth", data: signupLegalMetadata(), ...captcha } });
    setBusy(false);
    if (error) { renewToken(); toast.error(authErrorMessage(error)); return; }
    if (!data.session) setSent(true);
  }

  async function forgot() {
    if (!email) { toast.error("Enter your email address first"); return; }
    if (busy || !ready) return;
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + "/reset-password", ...captcha });
    setBusy(false); renewToken();
    if (error) toast.error(authErrorMessage(error));
    else toast.success("Password reset link sent");
  }

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <MaintenanceBanner className="mb-4" />
        <div className="instrument p-6">
          {sent ? (
            <div className="space-y-3 text-center">
              <p className="readout text-xs uppercase text-amber">Awaiting confirmation</p>
              <h2 className="text-xl font-semibold">Check your email</h2>
              <p className="text-sm text-muted-foreground">We sent a confirmation link to <span className="text-foreground">{email}</span>. Follow the link to confirm your account and sign in.</p>
            </div>
          ) : (
            <Tabs value={tab} onValueChange={(v) => setTab(v === "signup" ? "signup" : "signin")}>
              {showCreate ? <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="signin">Sign in</TabsTrigger>
                <TabsTrigger value="signup">Create account</TabsTrigger>
              </TabsList> : <h2 className="text-xl font-semibold">Sign in</h2>}
              {(["signin", "signup"] as const).map((mode) => (
                <TabsContent key={mode} value={mode}>
                  <form onSubmit={mode === "signin" ? signIn : signUp} className="mt-4 space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor={`${mode}-email`}>Email</Label>
                      <Input id={`${mode}-email`} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor={`${mode}-pw`}>Password</Label>
                      <Input id={`${mode}-pw`} type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                    </div>
                    {mode === "signup" && (
                      <label className="flex items-start gap-2 text-xs text-muted-foreground">
                        <Checkbox checked={agreed} onCheckedChange={v => setAgreed(v === true)} className="mt-0.5" aria-label="Accept the Terms and the Privacy Policy" />
                        <span>I am at least {LEGAL_OPERATOR.minimumAge} and I accept the <Link to="/terms" target="_blank" className="text-primary hover:underline">Terms of Service</Link>. I have read the <Link to="/privacy" target="_blank" className="text-primary hover:underline">Privacy Policy</Link>.</span>
                      </label>
                    )}
                    <Button type="submit" className="w-full" disabled={busy || !ready || (mode === "signup" && !agreed)}>
                      {mode === "signin" ? "Sign in" : "Create account"}
                    </Button>
                    {mode === "signin" && (
                      <Button type="button" variant="link" disabled={busy || !ready} onClick={forgot} className="w-full text-xs text-muted-foreground hover:text-primary">Forgot your password?</Button>
                    )}
                    {mode === "signup" && betaRequests && (
                      <p className="text-center text-xs text-muted-foreground">New here? <Link to="/request-access" className="text-primary hover:underline">{JOIN_LABEL}</Link> first. We open accounts in small groups; when your invitation arrives, create your account here with the same e-mail address.</p>
                    )}
                  </form>
                </TabsContent>
              ))}
              {SITE_KEY && <div className="mt-4 flex justify-center"><TurnstileWidget siteKey={SITE_KEY} action={AUTH_TURNSTILE_ACTION} onToken={onToken} onError={() => setCaptchaFailed(true)} resetKey={resetKey} /></div>}
              {captchaFailed && <p role="alert" className="mt-2 text-xs text-destructive">The security check could not load. If signing in fails, disable blockers for this page and reload.</p>}
              {!showCreate && betaRequests && (
                <div className="mt-5 space-y-2 border-t border-border pt-4 text-center text-sm text-muted-foreground">
                  <p>New here? <Link to="/request-access" className="text-primary hover:underline">{JOIN_LABEL}</Link></p>
                  <p>Got your invitation? <button type="button" className="text-primary hover:underline" onClick={() => { setInvited(true); setTab("signup"); }}>Create account</button></p>
                </div>
              )}
            </Tabs>
          )}
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground"><Link to="/" className="hover:text-primary">← Back</Link></p>
        <LegalFooter className="mt-6" />
      </div>
    </div>
  );
}
