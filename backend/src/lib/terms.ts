/** Version date of the Terms of Service and Privacy Policy shown in the app (frontend/src/legal.tsx). Change both together. */
export const TERMS_VERSION = "2026-12-04";

/**
 * Creating an account needs a clear "I accept" from the person. Returns the message to refuse with, or null if fine.
 * On by default. Only REQUIRE_TERMS_ACCEPTANCE=false (used by the automated tests) switches it off.
 */
export function termsError(body: unknown, env: Record<string, string | undefined>): string | null {
  if (env.REQUIRE_TERMS_ACCEPTANCE === "false") return null;
  const accepted = (body as { acceptTerms?: unknown } | null | undefined)?.acceptTerms === true;
  return accepted ? null : "You must accept the Terms of Service and Privacy Policy to create an account";
}
