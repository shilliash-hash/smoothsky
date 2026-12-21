// CR-67b: approval e-mail for the closed beta, sent through Resend's HTTP API (server only; the key never reaches the browser).
// Secret: RESEND_API_KEY (Worker secret, "Sending access" key for smoothsky.net). Optional BETA_MAIL_FROM overrides the sender.
const SITE = "https://smoothsky.net";
const DISCORD = "https://discord.gg/Ptepd4dVNF";

export type MailResult = { sent: true } | { sent: false; reason: string };

export function betaInviteContent(email: string) {
  const subject = "Your SmoothSky beta access is approved";
  const link = `${SITE}/auth?email=${encodeURIComponent(email)}`; // CR-90: pre-fills the sign-up form
  const text = [
    "Good news: your access to the SmoothSky closed beta is approved.",
    "",
    `1. Open ${link} and choose "Create account".`,
    `2. Use exactly this e-mail address: ${email}`,
    "3. Confirm your address with the link we e-mail you, then sign in.",
    "",
    `Questions? ${DISCORD}`,
    "",
    "See you in the air,",
    "SmoothSky Team",
  ].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `<h2>Welcome to the SmoothSky closed beta</h2>
<p>Your access has been approved.</p>
<ol>
<li>Open <a href="${esc(link)}">${SITE}/auth</a> and choose <b>Create account</b>.</li>
<li>Use exactly this e-mail address: <b>${esc(email)}</b></li>
<li>Confirm your address with the link we e-mail you, then sign in.</li>
</ol>
<p>Questions? Join us on <a href="${DISCORD}">Discord</a>.</p>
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
