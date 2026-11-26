import { getKotgBookingsWithClients } from "./google-sheets";
import { eventKeyOf } from "./kotg-client";

/**
 * Resolve a BookingID (what the /events/[id] URL and the per-event API
 * routes carry) to the key Evently stores that event's data under — the
 * Magnet EventID, so every booking row of one event shares one roster,
 * checklist and approval. Returns null when the booking isn't in the Sheet.
 *
 * Throws if the Sheet can't be read: guessing a key during an outage could
 * save data under the wrong event.
 */
export async function resolveEventKey(bookingId: string): Promise<string | null> {
  const all = await getKotgBookingsWithClients();
  const b = all.find((x) => x.booking.BookingID === bookingId);
  return b ? eventKeyOf(b) : null;
}
