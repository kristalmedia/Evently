import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canApproveEvent } from "@/lib/permissions";
import { eventKeyOrError } from "@/lib/event-lock";
import { setEventApproval } from "@/lib/shadow-events";
import { logAudit } from "@/lib/store";

/**
 * POST — Manager approval lock. Body: { approved: boolean }.
 *
 *   approved: true   "Review & Approve" / "Submit Approval": locks every
 *                    input and write endpoint on the event for every role,
 *                    Super Admin included.
 *   approved: false  "Revoke Approval": unlocks so Admins can edit again.
 *
 * The lock is stored once per event (Magnet EventID), so it holds for every
 * booking row of the event, whichever booking URL it was opened through.
 *
 * Auth: Manager role only (events.approve — Super Admin is deliberately
 * excluded per the rules).
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ bookingId: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
  if (!canApproveEvent(user)) {
    return NextResponse.json({ error: "Only Managers can approve events." }, { status: 403 });
  }
  const { bookingId } = await params;
  const body = (await req.json().catch(() => ({}))) as { approved?: unknown };
  if (typeof body.approved !== "boolean") {
    return NextResponse.json({ error: "approved must be true or false." }, { status: 400 });
  }

  const resolved = await eventKeyOrError(bookingId);
  if (resolved.error) return resolved.error;
  const eventKey = resolved.eventKey;

  await setEventApproval(eventKey, body.approved, user);

  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user,
    eventId: bookingId,
    details: `Event ${body.approved ? "approved (locked)" : "approval revoked (unlocked)"} by Manager`,
  });
  return NextResponse.json({ ok: true, approved: body.approved, eventKey });
}
