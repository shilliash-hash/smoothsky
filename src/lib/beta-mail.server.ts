// CR-67b: approval e-mail for the closed beta, sent through Resend's HTTP API (server only; the key never reaches the browser).
// Secret: RESEND_API_KEY (Worker secret, "Sending access" key for smoothsky.net). Optional BETA_MAIL_FROM overrides the sender.
const SITE = "https://smoothsky.net";
const DISCORD = "https://discord.gg/Ptepd4dVNF";

export type MailResult = { sent: true } | { sent: false; reason: string };

// CR-111: Discord is a condition of the beta (ACARS, news and support live there), so it is step 1 and not a footnote.
export function betaInviteContent(email: string) {
  const subject = "Your SmoothSky beta invitation: join Discord first";
  const link = `${SITE}/auth?email=${encodeURIComponent(email)}`; // CR-90: pre-fills the sign-up form
  const text = [
    "Welcome! Your request for the SmoothSky closed beta has been accepted.",
    "",
    "IMPORTANT: joining our Discord server is required. Without it you cannot take part in the beta.",
    "SmoothSky flights are flown in your simulator and tracked by our desktop app, SmoothSky ACARS. You get the app, help and news only on Discord.",
    "",
    "Do these steps in order:",
    "",
    `1. Join our Discord: ${DISCORD}`,
    `2. Create your account: ${link}`,
    `   Use exactly this e-mail address: ${email}`,
    "   Then confirm it with the link we e-mail you.",
    "3. On our Discord server, set your nickname to your SmoothSky name (pilot callsign or airline name), so we know who we are talking to.",
    "4. Download SmoothSky ACARS from our Discord and install it.",
    `5. Copy your ACARS key from ${SITE}/profile into the app. Now you are ready for your first flight.`,
    "",
    "WE NEED YOUR FEEDBACK",
    "This is a beta, so some things may be unclear or broken. Please don't stay silent: ask, report problems and tell us what you don't like. No question is too simple, and your feedback shapes the game.",
    "We write in English on Discord, so that everyone can follow. Simple English is perfectly fine.",
    "",
    "See you in the air,",
    "SmoothSky Team",
  ].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `<h2>Welcome to the SmoothSky closed beta</h2>
<p>Your request has been accepted.</p>
<p><b>Important: joining our Discord server is required. Without it you cannot take part in the beta.</b></p>
<p>SmoothSky flights are flown in your simulator and tracked by our desktop app, <b>SmoothSky ACARS</b>. You get the app, help and news only on Discord.</p>
<p>Do these steps in order:</p>
<ol>
<li><b><a href="${DISCORD}">Join our Discord</a></b></li>
<li><a href="${esc(link)}">Create your account</a>. Use exactly this e-mail address: <b>${esc(email)}</b>. Then confirm it with the link we e-mail you.</li>
<li>On our Discord server, set your <b>nickname</b> to your SmoothSky name (pilot callsign or airline name), so we know who we are talking to.</li>
<li>Download <b>SmoothSky ACARS</b> from our Discord and install it.</li>
<li>Copy your ACARS key from <a href="${SITE}/profile">your profile</a> into the app. Now you are ready for your first flight.</li>
</ol>
<p><b>We need your feedback.</b> This is a beta, so some things may be unclear or broken. Please don't stay silent: ask, report problems and tell us what you don't like. No question is too simple, and your feedback shapes the game.</p>
<p><b>We write in English on <a href="${DISCORD}">Discord</a></b>, so that everyone can follow. Simple English is perfectly fine.</p>
<p>See you in the air,<br>SmoothSky Team</p>`;
  return { subject, text, html };
}

export async function sendBetaInvite(email: string): Promise<MailResult> {
  const key = process.env["RESEND_API_KEY"];
  if (!key) return { sent: false, reason: "RESEND_API_KEY is not set on the Worker" };
  const from = process.env["BETA_MAIL_FROM"] || "SmoothSky Team <smoothsky@smoothsky.net>";
  const { subject, text, html } = betaInviteContent(email);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [email], subject, text, html }),
    });
    if (res.ok) return { sent: true };
    let detail = "";
    try { detail = String(((await res.json()) as { message?: unknown }).message ?? ""); } catch { /* not JSON */ }
    return { sent: false, reason: `Resend answered HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ""}` };
  } catch (e) {
    return { sent: false, reason: e instanceof Error ? e.message.slice(0, 160) : "network error" };
  }
}
