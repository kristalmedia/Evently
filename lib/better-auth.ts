import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "@better-auth/memory-adapter";
import type { MicrosoftEntraIDProfile } from "@better-auth/core/social-providers";

/**
 * Better Auth's own user/session/account records.
 *
 * Previously: pure in-memory with no persistence. Every `pnpm dev` restart,
 * every pm2 reload, every HMR route recompile that missed the globalThis
 * handoff wiped the session table and bounced everyone back to the login
 * screen. For an app with Microsoft SSO that re-triggers Entra ID's
 * interactive login (prompt=login below), that was intolerable.
 *
 * Now: the same in-memory object (so memoryAdapter can mutate it directly)
 * BUT backed by a JSON snapshot on disk. On startup we restore the snapshot
 * if present; every 2s, if the live object's serialised form has changed
 * from the last snapshot, we flush it back to disk. That interval is long
 * enough that a signin→validate→logout flow collapses to one or two writes
 * instead of dozens, and short enough that an unexpected `pnpm dev` restart
 * loses at most 2s of session activity (and sessions are long-lived anyway).
 *
 * Path is configurable via AUTH_SESSION_DB_PATH; defaults to
 * .data/better-auth.json at the project root (gitignored). Resetting the
 * file (or deleting it) is the clean "sign everyone out" gesture.
 */
const DB_PATH = process.env.AUTH_SESSION_DB_PATH || ".data/better-auth.json";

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

/** Resolved DB path — also exported for the Settings page's status row. */
export const sessionDbPath = DB_PATH;

interface BetterAuthDB {
  user: unknown[];
  session: unknown[];
  account: unknown[];
  verification: unknown[];
  rateLimit: unknown[];
}

function emptyDB(): BetterAuthDB {
  return { user: [], session: [], account: [], verification: [], rateLimit: [] };
}

/** JSON reviver that rehydrates ISO-8601 date strings back into Date
 *  objects. JSON.stringify writes a Date as the result of toISOString(),
 *  so a round-trip would otherwise leave Better Auth's internal
 *  `createdAt.toISOString()` / `expiresAt.getTime()` calls crashing on
 *  a plain string. Regex is strict — only the exact shape Date
 *  produces, no loose date-looking strings — so unrelated fields like
 *  "2026-11-25" aren't accidentally converted. */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
function reviveDates(_key: string, value: unknown): unknown {
  if (typeof value === "string" && ISO_DATE_RE.test(value)) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return value;
}

function loadSnapshotFromDisk(): BetterAuthDB | null {
  try {
    if (!existsSync(DB_PATH)) return null;
    const raw = readFileSync(DB_PATH, "utf8");
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw, reviveDates) as Partial<BetterAuthDB>;
    return {
      user: Array.isArray(parsed.user) ? parsed.user : [],
      session: Array.isArray(parsed.session) ? parsed.session : [],
      account: Array.isArray(parsed.account) ? parsed.account : [],
      verification: Array.isArray(parsed.verification) ? parsed.verification : [],
      // rateLimit is safe to drop on reload — it's transient by design.
      rateLimit: [],
    };
  } catch {
    // A corrupted snapshot shouldn't block startup — fall through to an
    // empty DB and let the next successful flush replace the bad file.
    return null;
  }
}

function writeSnapshot(data: BetterAuthDB): void {
  try {
    const dir = dirname(DB_PATH);
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(DB_PATH, JSON.stringify(data), "utf8");
  } catch {
    // Best-effort — a read-only filesystem (Docker) or permission error
    // shouldn't crash the auth layer. The sessions just revert to the
    // old "lost on restart" behaviour until the write path is fixed.
  }
}

const g = globalThis as unknown as {
  __kristal_better_auth_db?: BetterAuthDB;
  __kristal_better_auth_persist_interval?: NodeJS.Timeout;
  __kristal_better_auth_last_serialised?: string;
};

// Load the snapshot once per process. Subsequent HMR reloads of this
// module hit the globalThis cache and keep the live object identity.
const memoryDB: BetterAuthDB =
  g.__kristal_better_auth_db ??
  (g.__kristal_better_auth_db = loadSnapshotFromDisk() ?? emptyDB());

// Periodic flush — 2s interval, diff-gated so a quiet period makes zero
// disk writes. Registered once per process via a globalThis-guarded
// handle, so Next.js dev-mode HMR doesn't stack a new interval on every
// module reload.
if (!g.__kristal_better_auth_persist_interval) {
  g.__kristal_better_auth_last_serialised = JSON.stringify(memoryDB);
  g.__kristal_better_auth_persist_interval = setInterval(() => {
    const current = JSON.stringify(memoryDB);
    if (current === g.__kristal_better_auth_last_serialised) return;
    writeSnapshot(memoryDB);
    g.__kristal_better_auth_last_serialised = current;
  }, 2_000);
  // Unref so this interval alone can't hold the event loop open on
  // shutdown. The process can still exit cleanly; one last flush
  // happens via the beforeExit hook below.
  g.__kristal_better_auth_persist_interval.unref?.();

  // Flush on clean process exit — handles `next build` exits, graceful
  // PM2 reloads, and Ctrl-C on `pnpm dev`. Harmless on kill -9 (nothing
  // runs), which is why the 2s periodic flush is the primary mechanism.
  process.once("beforeExit", () => {
    writeSnapshot(memoryDB);
  });
}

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

function createAuth() {
  const expiresInSeconds = sessionDurationDays * 24 * 60 * 60;
  // memoryAdapter types its argument with an index signature; our
  // BetterAuthDB type names each table explicitly for the persistence
  // code's benefit. The cast preserves the known shape while satisfying
  // the adapter's looser generic — the table set already matches
  // Better Auth's expected default core models.
  return betterAuth({
    database: memoryAdapter(memoryDB as unknown as Record<string, unknown[]>),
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
  });
}

// Same globalThis-anchoring as memoryDB above — betterAuth() must only run
// once per process, otherwise a fresh instance (with its own closures over
// a fresh memoryAdapter binding) could stop agreeing with itself across
// separately-compiled dev routes even though memoryDB itself is shared.
const authGlobal = globalThis as unknown as { __kristal_better_auth?: ReturnType<typeof createAuth> };
export const auth = authGlobal.__kristal_better_auth ?? (authGlobal.__kristal_better_auth = createAuth());
