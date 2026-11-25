import type { KotgBookingWithClient } from "./google-sheets-types";
import {
  getOrCreateShadowEvent,
  purgeMissingShadowEvents,
} from "./shadow-events";

/**
 * Reconciles the KOTG bookings we just fetched from the Sheet against the
 * Evently shadow-event store. Called opportunistically after every server-side
 * fetch of the bookings list (page load, API refresh).
 *
 * Nov 2026 strip: automatic in-app + email notification fan-outs have been
 * REMOVED pending a full rewrite of Evently's notification settings. What
 * remains is the structural plumbing:
 *   - Lazy-init a shadow record for every Active Sheet booking, so later
 *     reads from getShadowEvent find a record without each caller having
 *     to construct one.
 *   - Garbage-collect shadow records whose bookingIds are no longer
 *     present in the Sheet (Sales deletes should not accumulate orphan
 *     Evently state).
 *
 * The announcement fan-outs (announceActiveBooking / announceConfirmedEvent)
 * and their shadow-side gates (markActiveNotified / markConfirmedNotified)
 * are no longer invoked here. Those helpers still exist in the codebase
 * for the eventual rebuild but are dormant; this function's return shape
 * is preserved so callers compile, with both notification counters
 * permanently zero.
 */
export function reconcileKotgBookings(
  bookings: KotgBookingWithClient[],
): { newlyNotified: number; newlyConfirmed: number; purged: number } {
  const active = bookings.filter(
    (b) => b.booking.Status.trim().toLowerCase() === "active",
  );

  for (const b of active) {
    const bookingId = b.booking.BookingID;
    if (!bookingId) continue;
    // Lazy-init so any subsequent read from getShadowEvent finds a record.
    getOrCreateShadowEvent(bookingId);
  }

  const activeBookingIds = new Set(bookings.map((b) => b.booking.BookingID).filter(Boolean));
  const purged = purgeMissingShadowEvents(activeBookingIds);

  return { newlyNotified: 0, newlyConfirmed: 0, purged };
}
