/**
 * Browser-safe KOTG helpers. Split out of lib/kotg-projection.ts because
 * that module imports the shadow-events store (which persists to disk via
 * node:fs) and must stay server-only. Client components import from here;
 * kotg-projection re-exports these for server callers.
 */

const HIDDEN_SHEET_STATUSES = new Set(["cancelled", "canceled"]);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** False for Sheet statuses Evently hides everywhere (Cancelled). */
export function isVisibleBookingStatus(sheetStatus: string): boolean {
  return !HIDDEN_SHEET_STATUSES.has(sheetStatus.trim().toLowerCase());
}

/** YYYY-MM-DD + 1 day (UTC-safe). Returns the input unchanged if unparseable. */
export function addOneDayISO(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + 1);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** The FullCalendar-ready end value for a calendar item — the Sheet's
 *  inclusive end + 1 day for multi-day events (so every day in the
 *  span renders explicitly), or undefined for a single-day/no-end
 *  event (FullCalendar renders the single day without the shift). */
export function fullCalendarEnd(
  start: string | undefined,
  end: string | undefined,
): string | undefined {
  if (!end || !start) return undefined;
  if (end <= start) return undefined;
  return addOneDayISO(end);
}

/** The key Evently stores per-event data under: the Magnet EventID (shared
 *  by every ServiceBookings row of one event), or the BookingID for a
 *  booking with no EventID. */
export function eventKeyOf(b: { booking: { EventID?: string; BookingID: string } }): string {
  return b.booking.EventID?.trim() || b.booking.BookingID;
}
