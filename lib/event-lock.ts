import { NextResponse } from "next/server";
import { isWritableForApproval } from "./shadow-events";
import type { WriteScope } from "./approval";
import { resolveEventKey } from "./event-key";

/** 423 response when the approval workflow doesn't allow this write:
 *  the event is submitted / partially / fully approved (locked for every
 *  role, Super Admin included), or it is Pending Resolve and this part
 *  isn't one of the items to resolve. Returns null when writes are allowed. */
export function lockedResponse(
  eventKey: string,
  scope: WriteScope = { kind: "other" },
): NextResponse | null {
  if (isWritableForApproval(eventKey, scope)) return null;
  return NextResponse.json(
    { error: "This event is locked by the approval workflow. Only items an approver sent back for resolving can be changed." },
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
