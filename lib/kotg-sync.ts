import type { KotgBookingWithClient } from "./google-sheets-types";

/**
 * Historical hook run after every Sheet fetch. It used to (a) lazily create
 * an in-memory record per booking, (b) fire notification fan-outs and
 * (c) garbage-collect records whose booking left the Sheet — (c) once wiped
 * every roster when the Sheet briefly came back empty.
 *
 * With PostgreSQL as the store, none of that applies: records are only
 * written when someone saves real data, notifications are disabled, and
 * Evently never deletes saved event data because a Sheet row disappeared.
 * Kept as a no-op so the call sites (and its return shape) stay stable.
 */
export function reconcileKotgBookings(
  _bookings: KotgBookingWithClient[],
): { newlyNotified: number; newlyConfirmed: number; purged: number } {
  return { newlyNotified: 0, newlyConfirmed: 0, purged: 0 };
}
