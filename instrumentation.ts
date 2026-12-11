/**
 * Runs once when the Next.js server starts: connects to PostgreSQL, applies
 * migrations, performs the first-run import, and loads the read caches —
 * before any request is served.
 *
 * The `NEXT_RUNTIME === "nodejs"` guard must wrap the import (not early-
 * return) so the database code is compiled out of the edge bundle.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { ensureDbReady } = await import("./lib/db-init");
    await ensureDbReady();
    const { startMagnetEventPoll } = await import("./lib/notification-settings");
    startMagnetEventPoll();
  }
}
