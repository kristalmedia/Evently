import { NextResponse } from "next/server";
import { isEventLocked } from "./shadow-events";

/** 423 response when the event is Manager-approved (locked for every role,
 *  Super Admin included). Returns null when writes are allowed. Every
 *  per-event write endpoint calls this before touching the record. */
export function lockedResponse(bookingId: string): NextResponse | null {
  if (!isEventLocked(bookingId)) return null;
  return NextResponse.json(
    { error: "This event is approved and locked. A Manager must revoke approval before anything can be changed." },
    { status: 423 },
  );
}
