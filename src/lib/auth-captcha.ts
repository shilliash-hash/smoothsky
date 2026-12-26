// CR-112: Turnstile on /auth. The token goes to Supabase Auth ("CAPTCHA protection"), which verifies it for sign-in, sign-up and password reset.
export const AUTH_TURNSTILE_ACTION = "auth";

/**
 * Buttons wait for a token, but never lock a player out on our side: no site key, or a widget that failed to load, lets the
 * request through without a token. Supabase then decides (it refuses while CAPTCHA protection is on, accepts while it is off).
 */
export function captchaReady(s: { siteKey: string; token: string | null; failed: boolean }): boolean {
  return !s.siteKey || !!s.token || s.failed;
}

export function authErrorMessage(e: { message: string; code?: string | undefined }): string {
  if (e.code === "captcha_failed" || /captcha/i.test(e.message)) return "The security check failed. Please try again; if it keeps failing, disable blockers for this page and reload.";
  if (e.message === "Invalid login credentials") return "Invalid email or password";
  return e.message;
}
