import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canApproveEvent } from "@/lib/permissions";
import { getKotgBookingsWithClients } from "@/lib/google-sheets";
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
 * One logical event can span several ServiceBookings rows sharing an
 * EventID; the flag is applied to every booking in that group so the
 * lock holds no matter which booking URL the event is opened through.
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

  let bookingIds = [bookingId];
  try {
    const all = await getKotgBookingsWithClients();
    const target = all.find((b) => b.booking.BookingID === bookingId);
    if (!target) {
      return NextResponse.json({ error: "Booking not found." }, { status: 404 });
    }
    const eventId = target.booking.EventID?.trim();
    if (eventId) {
      bookingIds = all
        .filter((b) => (b.booking.EventID ?? "").trim() === eventId)
        .map((b) => b.booking.BookingID);
    }
  } catch {
    // Sheet outage: fall back to the single booking — still enforces the
    // lock on the page the Manager is looking at.
  }

  for (const id of bookingIds) setEventApproval(id, body.approved, user);

  logAudit({
    kind: "STATUS_CHANGED",
    actor: user,
    eventId: bookingId,
    details: `Event ${body.approved ? "approved (locked)" : "approval revoked (unlocked)"} by Manager — ${bookingIds.length} booking${bookingIds.length === 1 ? "" : "s"}`,
  });
  return NextResponse.json({ ok: true, approved: body.approved, bookingIds });
}
