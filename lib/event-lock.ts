import { NextResponse } from "next/server";
import { isEventLocked } from "./shadow-events";
import { resolveEventKey } from "./event-key";

/** 423 response when the event is Manager-approved (locked for every role,
 *  Super Admin included). Returns null when writes are allowed. */
export function lockedResponse(eventKey: string): NextResponse | null {
  if (!isEventLocked(eventKey)) return null;
  return NextResponse.json(
    { error: "This event is approved and locked. A Manager must revoke approval before anything can be changed." },
    { status: 423 },
  );
}

/** Route helper: BookingID from the URL → event key, or an error response
 *  (404 unknown booking, 503 Sheet unreachable). */
export async function eventKeyOrError(
  bookingId: string,
): Promise<{ eventKey: string; error?: undefined } | { eventKey?: undefined; error: NextResponse }> {
  try {
    const eventKey = await resolveEventKey(bookingId);
    if (!eventKey) {
      return { error: NextResponse.json({ error: "Booking not found." }, { status: 404 }) };
    }
    return { eventKey };
  } catch {
    return {
      error: NextResponse.json(
        { error: "Couldn't reach the Magnet sheet to identify this event. Try again in a moment." },
        { status: 503 },
      ),
    };
  }
}
