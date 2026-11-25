import type { KotgBookingWithClient } from "./google-sheets-types";

/**
 * Event notification fan-out helpers — DISABLED Nov 2026.
 *
 * Both exported functions used to:
 *   - broadcast an in-app notification to every active user,
 *   - push a per-Manager "fill your roster" notification, and
 *   - fire an SMTP courtesy email to the full org.
 *
 * All three paths have been cut: they fired automatically on Sheet
 * reconciliation (every /dashboard, /events, /calendar visit) which,
 * combined with the in-memory shadow store being wiped on each restart,
 * caused repeated bombardments of 14+ notifications/emails whenever
 * someone signed back in.
 *
 * The functions are kept as no-op stubs so the eventual rebuild can
 * replace the bodies without the call sites changing. The caller in
 * lib/kotg-sync.ts no longer invokes them, so the booking argument is
 * only used to satisfy the public signature for anyone still calling
 * from app routes (e.g. app/api/kotg/[bookingId]/hr/route.ts — also
 * now gated off, see that file).
 *
 * To rewire later:
 *   - Replace both bodies with the new notification path (per-user
 *     preference, batching, digest, whatever lands).
 *   - Re-enable the dispatch calls in lib/kotg-sync.ts (search for
 *     "DISABLED Nov 2026" in that file) and in the HR complete route.
 *   - Re-enable email delivery via EMAIL_NOTIFICATIONS_ENABLED=1 only
 *     after the new notification settings are wired up.
 */

export async function announceActiveBooking(
  _booking: KotgBookingWithClient,
): Promise<void> {
  // Dormant until the notification rebuild lands.
}

export async function announceConfirmedEvent(
  _booking: KotgBookingWithClient,
): Promise<void> {
  // Dormant until the notification rebuild lands.
}
