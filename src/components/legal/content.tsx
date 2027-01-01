import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { LEGAL_OPERATOR as OP, LEGAL_VERSIONS } from "@/lib/legal";

/**
 * CR-86: texts of the legal documents. Static, no reads. DRAFT prepared for review by a lawyer:
 * this is not legal advice. Placeholders in [SQUARE BRACKETS] must be filled in before go-live.
 * When the meaning changes, publish a new version (docs/sql/0182 footer + LEGAL_VERSIONS in src/lib/legal.ts).
 */
const H = ({ children }: { children: ReactNode }) => <h2 className="mt-8 border-b border-border pb-2 text-lg font-semibold">{children}</h2>;
const P = ({ children }: { children: ReactNode }) => <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{children}</p>;
const L = ({ items }: { items: ReactNode[] }) => <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
const Mail = () => <a className="text-primary hover:underline" href={`mailto:${OP.email}`}>{OP.email}</a>;
const T = ({ rows }: { rows: [string, string, string][] }) => (
  <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[560px] text-left text-xs">
    <thead className="text-muted-foreground"><tr className="border-b border-border">{["What", "Why", "Legal basis (GDPR art. 6(1))"].map(h => <th key={h} className="py-2 pr-3 font-medium uppercase">{h}</th>)}</tr></thead>
    <tbody>{rows.map(r => <tr key={r[0]} className="border-b border-border/60 align-top">{r.map((c, i) => <td key={i} className="py-2 pr-3">{c}</td>)}</tr>)}</tbody>
  </table></div>
);

export function TermsContent() {
  return <>
    <P>Version {LEGAL_VERSIONS.terms}. These Terms are the rules (regulamin) for the electronically supplied service SmoothSky within the meaning of the Polish Act on Providing Services by Electronic Means.</P>
    <H>1. Who runs SmoothSky</H>
    <P>SmoothSky ({OP.site}) is run by {OP.name}, {OP.address} (“we”). Contact: <Mail />. Electronic contact point for users and authorities (EU Digital Services Act, art. 11–12): the same address, in Polish or English.</P>
    <H>2. The service</H>
    <L items={[
      "SmoothSky is a free online airline-management game for flight-simulator users: the web application, the SmoothSky ACARS desktop client and the optional in-simulator panel.",
      "Playing is free. There are no paid features, no paid currency and no pay-to-win. Voluntary support is described in the Supporting SmoothSky terms.",
      "SmoothSky is in development (beta). Features, balance and economy rules change. We aim to keep your progress, but we may correct balances or results caused by bugs or abuse by adding new, visible correction entries. We never silently rewrite settled flights.",
      "Technical requirements: a current web browser with JavaScript and local storage enabled, an e-mail address, and for ACARS a Windows or macOS computer with Microsoft Flight Simulator 2020/2024 or X-Plane 12. Using any online service carries usual internet risks (e.g. malware, phishing); never share your password or ACARS key.",
    ]} />
    <H>3. Your account</H>
    <L items={[
      `You must be at least ${OP.minimumAge} years old.`,
      "One person, one account. Creating or controlling several accounts (multi-accounting) is not allowed.",
      "Keep your password and ACARS key secret. You are responsible for activity under your account; tell us at once if you suspect misuse. You can rotate the ACARS key in your profile.",
      "The contract starts when you create the account and lasts until you delete it or it is terminated under section 8. You can delete your account at any time in Pilot profile → Privacy & data.",
    ]} />
    <H>4. Smooth Coins and virtual items</H>
    <L items={[
      "Smooth Coins (SC), aircraft, bases, stakes, badges and every other in-game item are game data. They have no monetary value, cannot be bought with money, sold, exchanged for money or anything of value, or transferred outside the game mechanics.",
      "You receive a personal, non-transferable licence to use them while your account exists. You do not own them.",
      "Trading in-game items or accounts for real money or other value is prohibited.",
    ]} />
    <H>5. Fair play</H>
    <P>You must not:</P>
    <L items={[
      "exploit bugs or unintended mechanics instead of reporting them;",
      "manipulate, fake or replay ACARS data, telemetry, fuel, landing data or PIREPs, or alter the ACARS client to do so;",
      "move SC or value between accounts you control or coordinate with (laundering), or use other accounts to bypass licence tiers, limits or cooldowns;",
      "automate gameplay beyond the official ACARS client, or overload the service;",
      "use airline names, ICAO codes, callsigns or messages that are vulgar, unlawful, hateful, harassing, impersonate others or infringe trademarks;",
      "harass other players or attempt to access accounts or data that are not yours;",
      "spam, insult, threaten or deliberately disrupt people on the SmoothSky Discord server, or try to damage SmoothSky, its players or its reputation by sabotage or false reports. Honest criticism and bug reports are welcome and are never a breach.",
    ]} />
    <P>These rules apply in the game and on the SmoothSky Discord server.</P>
    <P>If we find a breach we may, proportionately: reverse its effects with correction entries, hold flights for review, rename content, restrict features, or suspend or terminate the account. We tell you which rule was broken and why (statement of reasons), unless the law forbids it, and you can reply to <Mail /> to have the decision reviewed by a human.</P>
    <H>6. Content you create and reporting illegal content</H>
    <L items={[
      "Airline names, ICAO codes, callsigns, application messages and similar content are shown to other players (leaderboards, radar, airline dossier, recruitment) and, unless you opt out in your profile, your callsign may appear in posts on the SmoothSky Discord server.",
      "You give us a free, non-exclusive licence to store and display this content for running the game, for as long as your account exists (anonymised history excepted, see the Privacy Policy).",
      <>Anyone can report content they believe is illegal to <Mail /> with: where it is, why it is illegal, your name and e-mail (unless the report concerns child sexual abuse material) and a statement that the report is made in good faith. We confirm receipt, decide without undue delay and inform both sides.</>,
    ]} />
    <H>7. ACARS client and in-simulator panel</H>
    <L items={[
      "The ACARS client reads simulator data only while it runs and a flight is tracked, and sends it to SmoothSky with your ACARS key. It does not change simulator files.",
      "SmoothSky is not affiliated with Microsoft, Asobo, Laminar Research, Navigraph/SimBrief or any airline. Names of products, airlines and airports are used only to describe compatibility or game content.",
      "Nothing in SmoothSky may be used for real-world navigation or flight planning.",
    ]} />
    <H>8. Ending the contract</H>
    <L items={[
      "You can stop using SmoothSky and delete your account at any time, without giving a reason and without cost.",
      "We may terminate your account with 14 days’ notice by e-mail, or immediately for a serious or repeated breach of section 5 or 6, or when the law requires it. Deliberate exploiting, sabotage, threats and harassment are serious breaches. You may not open a new account after such a termination without our consent.",
      "If you do not sign in, use SmoothSky or fly for 6 months, we may delete your account. We e-mail you at least 30 days before; signing in during that time keeps the account.",
      "When an account is deleted, its airline is closed and its airline code becomes available to other players. If we shut down SmoothSky we will announce it at least 30 days ahead.",
    ]} />
    <H>9. Liability</H>
    <P>SmoothSky is free and provided as available. We take reasonable care to keep it running and your data safe, but we do not guarantee uninterrupted availability or that game progress can never be lost or corrected. To the extent the law allows, we are not liable for loss of virtual items or game progress. Nothing in these Terms limits liability that cannot be limited by law, including for intentional damage, gross negligence, or your statutory rights as a consumer.</P>
    <H>10. Complaints</H>
    <P>Send complaints about the service to <Mail /> with your account e-mail and a description of the problem. We answer within 14 days. As a consumer you may also use free help from your local consumer ombudsman (in Poland: miejski lub powiatowy rzecznik konsumentów) or a consumer organisation.</P>
    <H>11. Changes to these Terms</H>
    <P>We may change these Terms for important reasons (new features, law, security, abuse). We announce material changes at least 14 days ahead in the game and by e-mail. The new version applies once you accept it; if you do not accept it you may delete your account before it takes effect. Editorial fixes that do not change meaning apply without re-acceptance. For accounts created before 2 January 2027, the changes made in version 2027-01-02 (sections 5 and 8) apply from 17 January 2027.</P>
    <H>12. Law and courts</H>
    <P>Polish law applies. If you are a consumer living in another EU country, you keep the protection of the mandatory rules of your country’s law, and you may bring claims before the courts of your place of residence.</P>
  </>;
}

export function PrivacyContent() {
  return <>
    <P>Version {LEGAL_VERSIONS.privacy}. This policy explains how SmoothSky processes personal data under the General Data Protection Regulation (GDPR / RODO).</P>
    <H>1. Controller</H>
    <P>The controller is {OP.name}, {OP.address}. Contact for all data matters: <Mail />. We have not appointed a data protection officer (not required at our scale).</P>
    <H>2. What we process, why, and on what legal basis</H>
    <T rows={[
      ["Account: e-mail, password hash, sign-up and sign-in times, IP address and browser data in authentication logs", "Create and secure your account, send transactional e-mails (confirmation, password reset, invitation)", "(b) contract; (f) security"],
      ["Game profile: career, callsign, type ratings, home base, SimBrief username, airline name and ICAO code, fleet, flights, finances (ledgers), stakes, recruitment messages", "Run the game you signed up for", "(b) contract"],
      ["ACARS data: simulator position, altitude, speed, fuel, landing rate, simulator name, timestamps; ACARS client IP address in server logs", "Track and settle flights, detect impossible or manipulated data", "(b) contract; (f) fair play"],
      ["Public game data: airline name/ICAO, callsign, rankings, aggregated airport activity; callsign in Discord feed posts", "Leaderboards, radar, airline dossier, community feed", "(b) contract; (f) community — you can opt out of the Discord feed in your profile"],
      ["Access list: e-mail, admin note, decision dates; for a request made on the website also your Discord name, the simulator, how you heard of us, an optional message, a keyed hash of your IP address (not the address itself) and the result of the bot check", "Handle requests to join, limit abuse and multiple requests, invite players", "(f) managing access and preventing abuse; (b) steps before a contract"],
      ["Anti-abuse records: links between accounts flagged by SC-flow checks, and after deletion a keyed hash of your e-mail for 12 months", "Prevent multi-accounting and laundering of game currency", "(f) fair and secure game"],
      ["Consent log: which version of the Terms and this policy you accepted, and when", "Prove acceptance", "(c) accountability; (f) defence of claims"],
      ["Support via Ko-fi: name or nickname, e-mail, amount, date and the message you send (e.g. your ICAO code)", "Grant the Supporter badge, handle refunds, keep accounting records", "(b) contract; (c) tax and accounting law"],
      ["Messages you send us (e-mail, Discord)", "Answer you and keep a record of requests", "(f) communication; (c) where the law requires a record"],
    ]} />
    <P>Giving your e-mail address is necessary to create an account; everything else you enter is optional but some game features need it. We do not use your data for advertising, we do not sell it, and we do not profile you for marketing.</P>
    <H>3. Automated checks</H>
    <P>Flights are checked automatically (for example fuel burn or impossible positions). A check can hold a flight for review or add a correction entry, but it has no legal effect on you outside the game. You can ask for a human review at <Mail />.</P>
    <H>4. Who receives data</H>
    <P>Service providers that process data on our behalf under data-processing agreements:</P>
    <L items={[
      "Supabase Inc. — database, authentication and backups (data region: EU West, Ireland).",
      "Cloudflare, Inc. — hosting of the web application and ACARS endpoints, DNS, network security, and the Turnstile bot check on the join form and the sign-in page (it sees your IP address and browser data).",
      "Resend (Plus Five Five, Inc.) — delivery of transactional e-mails.",
      "Google LLC — web fonts loaded from Google servers (your IP address is visible to Google).",
    ]} />
    <P>Independent controllers, under their own privacy policies: Ko-fi and PayPal or Stripe (payments you make on Ko-fi), Discord (if you join our server; feed posts are published there), Google (YouTube: if you press Play on a film on our landing page or in the Pilot's Guide, your browser loads it from YouTube, which sees your IP address and browser data), Navigraph/SimBrief (our server requests your latest flight plan with the username you saved). Public game data is visible to other players.</P>
    <H>5. Transfers outside the EEA</H>
    <P>Some providers are based in the USA. Transfers rely on the EU–US Data Privacy Framework where the provider is certified, otherwise on the European Commission’s Standard Contractual Clauses. You can ask us for a copy of the safeguards.</P>
    <H>6. How long we keep data</H>
    <L items={[
      "Account and game profile: until you delete your account or the contract ends (see section 8). Accounts not used for 6 months may be deleted; we e-mail you at least 30 days before, and signing in keeps the account.",
      "Authentication and server logs: as kept by our providers, up to 90 days.",
      "Backups: overwritten in the provider’s regular cycle; deleted data may remain in a backup for a limited time and is not restored into the live game.",
      "Keyed e-mail hash after deletion: 12 months. Consent log: for as long as claims are possible (pseudonymised after deletion).",
      "Ko-fi support and accounting records: as long as tax law requires (in Poland usually 5 years from the end of the year).",
      "Access list entries: until your account is deleted or we stop approving accounts by hand, whichever is first. Requests from the website that are rejected or never answered: deleted after 180 days; the IP hash of any request: deleted after 30 days.",
    ]} />
    <H>7. Your rights</H>
    <P>You have the right to access your data and receive a copy, to rectify it, to erasure, to restrict processing, to data portability, and to object to processing based on legitimate interests (art. 6(1)(f)). Where processing is based on consent you can withdraw it at any time.</P>
    <L items={[
      "Self-service: Pilot profile → Privacy & data → “Download my data” (a JSON file, once per 24 hours) and “Delete my account”.",
      <>Everything else, including full flight telemetry records: e-mail <Mail /> from your account address. We answer within one month (extendable by two months for complex requests, with notice).</>,
      "You may lodge a complaint with a supervisory authority: in Poland the President of the Personal Data Protection Office (Prezes UODO, ul. Stawki 2, 00-193 Warszawa, uodo.gov.pl), or the authority in your EU country.",
    ]} />
    <H>8. What happens when you delete your account</H>
    <L items={[
      "You request deletion in your profile. It is carried out after a 7-day grace period, during which you can cancel. An administrator may complete it earlier on request. The same steps apply, without the grace period, when we delete an account after 6 months without use or for a breach of the Terms.",
      "Your sign-in identity is deleted; your e-mail, callsign, SimBrief username, messages, access-list entry and roles are removed; your ACARS key stops working; pending Discord posts about you are dropped.",
      "Your airline is renamed to an anonymous label (“Closed airline” + code) and closed, and its airline code becomes available to other players. Its settled flights and financial ledger stay, without your identity, because other players’ results, rankings and transactions depend on them. This remaining data no longer identifies you.",
      "Posts already published on Discord stay there; ask us and we will delete those we can.",
      "A keyed hash of your e-mail is kept for 12 months to detect repeated sign-ups used for abuse. Smooth Coins and items are not refunded or transferred.",
    ]} />
    <H>9. Security</H>
    <P>Data is encrypted in transit (HTTPS), access is limited by row-level security and server-side checks, financial actions run only inside audited database functions, and administrator access is restricted.</P>
    <H>10. Children</H>
    <P>SmoothSky is for users aged {OP.minimumAge} and over. If you believe a younger person has an account, tell us and we will delete it.</P>
    <H>11. Cookies and local storage</H>
    <P>See the <Link to="/cookies" className="text-primary hover:underline">Cookies and local storage</Link> notice.</P>
    <H>12. Changes</H>
    <P>We will announce material changes in the game and by e-mail before they apply.</P>
  </>;
}

export function CookiesContent() {
  return <>
    <P>SmoothSky uses no advertising cookies and no analytics or tracking tools. It stores only what is strictly necessary for the service you ask for, so no consent banner is needed (ePrivacy Directive art. 5(3); in Poland art. 399 of the Electronic Communications Law).</P>
    <H>Strictly necessary</H>
    <L items={[
      "Sign-in session (browser local storage, key starting with “sb-”): keeps you signed in. Removed when you sign out.",
      "Security cookies set by our hosting and network provider Cloudflare (for example bot protection), only when needed.",
    ]} />
    <H>Your preferences (local storage, never sent to us)</H>
    <L items={[
      "Units (kg/lb, gallons/litres), dispatch distance metric, airport tier and market filters, and “hide tips” choices.",
      "You can delete them at any time in your browser settings; the game will fall back to defaults.",
    ]} />
    <H>Third parties</H>
    <L items={[
      "Web fonts are loaded from Google’s servers, which see your IP address.",
      "The join page and the sign-in page load the Cloudflare Turnstile bot check from Cloudflare’s servers, which may set a technical cookie or token to tell people from bots.",
      "The films on the landing page and in the Pilot's Guide are played by YouTube (Google) in its privacy-enhanced mode. Nothing is loaded from YouTube until you press Play; after that YouTube may store data in your browser under its own policy.",
      "Links to Ko-fi, Discord, YouTube and SimBrief take you to sites with their own cookie policies.",
    ]} />
    <P>If we ever add analytics or other non-essential cookies, we will ask for your consent first.</P>
  </>;
}

export function SupporterTermsContent() {
  return <>
    <P>SmoothSky is free to play in full. Support is voluntary and keeps the servers running. It never buys a gameplay advantage.</P>
    <H>1. Donations on Ko-fi</H>
    <L items={[
      <>You can support SmoothSky on <a className="text-primary hover:underline" href={OP.kofi} target="_blank" rel="noopener noreferrer">Ko-fi</a>. Payments are processed by Ko-fi and PayPal or Stripe under their terms; we never see your card or bank details.</>,
      "As thanks we enable a cosmetic Supporter badge on your airline. Put your airline ICAO code or callsign in the Ko-fi message; we enable the badge by hand, usually within 7 days.",
      "The badge is cosmetic only: no Smooth Coins, no aircraft, no better prices, quotes, demand or limits, no priority in any market. Supporters and non-supporters play by identical rules.",
      "Smooth Coins and in-game items have no monetary value and can never be bought.",
    ]} />
    <H>2. Refunds</H>
    <L items={[
      <>Changed your mind? Write to <Mail /> within 14 days of the payment and we refund it in full, no questions asked; the badge is then removed.</>,
      "After 14 days refunds are at our discretion. If a payment is reversed or charged back, the badge is removed.",
      "This does not limit your statutory consumer rights.",
    ]} />
    <H>3. Your account</H>
    <P>The badge is tied to your account and cannot be transferred. If you delete your account the badge disappears; support older than 14 days is not refunded automatically.</P>
  </>;
}
