import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Logo } from "@/components/game/Logo";
// Google sign-in is hidden during the closed beta: the /~oauth broker is not served by the Worker (404) and OAuth accounts would bypass the admin approval gate.
import { accountHome } from "@/lib/account-home";
import { Checkbox } from "@/components/ui/checkbox";
import { LegalFooter } from "@/components/legal/LegalFooter";
import { LEGAL_OPERATOR, signupLegalMetadata } from "@/lib/legal";
import { usePublicSiteSettings } from "@/lib/site-settings";

export const Route = createFileRoute("/auth")({
  ssr: false,
  // CR-90: the invitation e-mail links to /auth?email=<approved address>
  validateSearch: (s: Record<string, unknown>): { email?: string } => { const e = s["email"]; return typeof e === "string" && e.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(e) ? { email: e } : {}; },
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
  const { email: invitedEmail } = Route.useSearch();
  const { betaRequests } = usePublicSiteSettings();
  const [email, setEmail] = useState(invitedEmail ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [agreed, setAgreed] = useState(false);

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
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) toast.error(error.message === "Invalid login credentials" ? "Invalid email or password" : error.message);
  }

  async function signUp(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (!agreed) { toast.error("Please accept the Terms and the Privacy Policy"); return; }
    setBusy(true);
    const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/auth", data: signupLegalMetadata() } });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    if (!data.session) setSent(true);
  }

  async function forgot() {
    if (!email) { toast.error("Enter your email address first"); return; }
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + "/reset-password" });
    if (error) toast.error(error.message);
    else toast.success("Password reset link sent");
  }

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="instrument p-6">
          {sent ? (
            <div className="space-y-3 text-center">
              <p className="readout text-xs uppercase text-amber">Awaiting confirmation</p>
              <h2 className="text-xl font-semibold">Check your email</h2>
              <p className="text-sm text-muted-foreground">We sent a confirmation link to <span className="text-foreground">{email}</span>. Follow the link to confirm your account and sign in.</p>
            </div>
          ) : (
            <Tabs defaultValue={invitedEmail ? "signup" : "signin"}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="signin">Sign in</TabsTrigger>
                <TabsTrigger value="signup">Create account</TabsTrigger>
              </TabsList>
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
                    <Button type="submit" className="w-full" disabled={busy || (mode === "signup" && !agreed)}>
                      {mode === "signin" ? "Sign in" : "Create account"}
                    </Button>
                    {mode === "signin" && (
                      <Button type="button" variant="link" onClick={forgot} className="w-full text-xs text-muted-foreground hover:text-primary">Forgot your password?</Button>
                    )}
                    {mode === "signup" && betaRequests && (
                      <p className="text-center text-xs text-muted-foreground">SmoothSky is in closed beta. <Link to="/request-access" className="text-primary hover:underline">Request access</Link> first, then sign up with the approved address.</p>
                    )}
                  </form>
                </TabsContent>
              ))}
            </Tabs>
          )}
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground"><Link to="/" className="hover:text-primary">← Back</Link></p>
        <LegalFooter className="mt-6" />
      </div>
    </div>
  );
}
