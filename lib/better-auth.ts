import { betterAuth, type BetterAuthOptions } from "better-auth";
import { pool } from "./db";
import type { MicrosoftEntraIDProfile } from "@better-auth/core/social-providers";

/**
 * Better Auth — Microsoft Entra ID sign-in. Its user / session / account /
 * verification tables live in PostgreSQL (same DATABASE_URL as the rest of
 * Evently; tables are created by lib/db-init.ts via Better Auth's own
 * migrator), so sign-ins survive restarts and deploys.
 */

/** Default session lifetime in days when SESSION_DURATION_DAYS isn't set.
 *  Chosen to match how the ops team wanted "keep me signed in for a month"
 *  to behave out of the box — a user who works once a month still comes
 *  back to an unexpired cookie. */
const DEFAULT_SESSION_DAYS = 30;

/** Parse a positive integer from an env var; returns null on blank/invalid
 *  so the caller can pick its own default. A zero or negative value also
 *  returns null, since better-auth treats expiresIn=0 as "cookie expires
 *  immediately" which isn't a sane config to accept silently. */
function envInt(name: string): number | null {
  const raw = process.env[name];
  if (!raw) return null;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The effective session lifetime in days. Read by createAuth AND exposed
 *  so the Settings page can display the current value without duplicating
 *  the parse rule. */
export const sessionDurationDays = envInt("SESSION_DURATION_DAYS") ?? DEFAULT_SESSION_DAYS;

/** Shown on the Settings page's "Sign-in session" card. */
export const sessionDbPath = "PostgreSQL (DATABASE_URL)";

/**
 * Entra ID doesn't always emit a plain `email` claim for managed/work
 * accounts. Fall back through the claims that reliably carry an email-shaped
 * identifier for org accounts, in order of trustworthiness.
 */
function extractEmail(profile: MicrosoftEntraIDProfile): string | null {
  return (
    profile.email ??
    profile.verified_primary_email?.[0] ??
    profile.upn ??
    profile.preferred_username ??
    null
  );
}

/** Options shared by the live auth instance and the schema migrator. */
export function authOptions() {
  const expiresInSeconds = sessionDurationDays * 24 * 60 * 60;
  return {
    database: pool(),
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
    // Session lifetime — see sessionDurationDays above. updateAge is the
    // "rolling refresh" window: as long as the user hits the app within
    // this many seconds, the cookie's expiry is pushed back toward
    // expiresIn again. 1 day is a reasonable cadence — frequent enough
    // that an active user's session effectively never expires, infrequent
    // enough that we aren't writing to the session row on every request.
    session: {
      expiresIn: expiresInSeconds,
      updateAge: 24 * 60 * 60,
    },
    // `next dev` silently falls back to another port when BETTER_AUTH_URL's
    // port is already taken (e.g. 3000 → 3001), which otherwise makes Better
    // Auth reject the request as a cross-origin CSRF attempt. Trust a small
    // range of common local dev ports in addition to the configured URL.
    trustedOrigins:
      process.env.NODE_ENV === "production"
        ? undefined
        : Array.from({ length: 6 }, (_, i) => `http://localhost:${3000 + i}`),
    socialProviders: {
      microsoft: {
        clientId: process.env.AZURE_AD_CLIENT_ID ?? "",
        clientSecret: process.env.AZURE_AD_CLIENT_SECRET ?? "",
        tenantId: process.env.AZURE_AD_TENANT_ID,
        // Always show the full interactive Microsoft sign-in screen (including
        // MFA) instead of silently reusing an existing browser SSO session —
        // "login" tells Entra ID to disregard any active session for this
        // specific authorization request.
        prompt: "login",
        mapProfileToUser(profile: MicrosoftEntraIDProfile) {
          const email = extractEmail(profile);
          return {
            email,
            name: profile.name,
            emailVerified: true,
          };
        },
      },
    },
  } satisfies BetterAuthOptions;
}

function createAuth() {
  return betterAuth(authOptions());
}

// betterAuth() runs once per process (globalThis survives dev HMR).
const authGlobal = globalThis as unknown as { __kristal_better_auth?: ReturnType<typeof createAuth> };
export const auth = authGlobal.__kristal_better_auth ?? (authGlobal.__kristal_better_auth = createAuth());
