import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { eventKeyOrError, lockedResponse } from "@/lib/event-lock";
import { canEditHr, canEditHrOvertime } from "@/lib/kotg-permissions";
import {
  getOrCreateShadowEvent,
  markHrComplete,
  updateShadowEvent,
} from "@/lib/shadow-events";
import type {
  MealTickMap,
  OvertimeLine,
} from "@/lib/shadow-events-types";
import { logAudit } from "@/lib/store";
import { unresolvedItems } from "@/lib/approval";

/** Departments whose staff are eligible for overtime. Matched
 *  case-sensitively against User.department (values in lib/types.ts). */
const OT_ELIGIBLE_DEPTS: readonly string[] = ["IT", "Technical"];

/**
 * PUT — replace the HR block with (a) a per-slot meal-tick map and
 *       (b) an overtime list, optionally marking HR complete.
 *
 *       Meal allowance is derived from the ticks (BND 5 per half, both
 *       halves = BND 10) so the client only sends the flags.
 *
 *       Overtime is HR-typed per row; the server validates staffDept is
 *       in the OT-eligible list, refusing the whole PUT on the first bad
 *       row so the client can point HR at the offending line rather than
 *       silently dropping it.
 *
 *       Marking complete flips the shadow record's eventlyStatus from
 *       HR_UNLOCKED → FINANCE_UNLOCKED. Idempotent — a repeat with
 *       complete:true is a no-op.
 */
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ bookingId: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
  const { bookingId } = await params;
  const resolved = await eventKeyOrError(bookingId);
  if (resolved.error) return resolved.error;
  const eventKey = resolved.eventKey;
  const locked = lockedResponse(eventKey, { kind: "budget" });
  if (locked) return locked;

  const body = (await req.json().catch(() => ({}))) as {
    mealTicks?: MealTickMap;
    overtime?: OvertimeLine[];
    complete?: boolean;
  };

  const shadow = getOrCreateShadowEvent(eventKey);

  // Split permission: canEditHr covers meal + complete (HR-only);
  // canEditHrOvertime is broader and includes Finance Lead during
  // FINANCE_UNLOCKED so Putri can adjust the OT amounts. A viewer must
  // hold at least one of them to reach this endpoint.
  const budgetResolve = unresolvedItems(shadow.approvalWorkflow).some((i) => i.key === "budget");
  const canMealOrComplete = canEditHr(user, shadow.eventlyStatus, budgetResolve);
  const canOt = canEditHrOvertime(user, shadow.eventlyStatus, budgetResolve);
  if (!canMealOrComplete && !canOt) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const submittedMealTicks: MealTickMap =
    body.mealTicks && typeof body.mealTicks === "object" ? body.mealTicks : {};
  const submittedOvertime: OvertimeLine[] = Array.isArray(body.overtime)
    ? body.overtime
    : [];

  // A caller without canEditHr can't alter meal ticks or flip the
  // completed flag — preserve the server-side truth for those two.
  const mealTicks = canMealOrComplete ? submittedMealTicks : shadow.hr.mealTicks;
  // A caller without canEditHrOvertime can't alter OT lines. In
  // practice this shouldn't happen (the client only shows OT inputs
  // when the viewer has canOt), but the server is the enforcement
  // point — never trust the client.
  const overtime = canOt ? submittedOvertime : shadow.hr.overtime;

  const badOt = overtime.find((l) => !OT_ELIGIBLE_DEPTS.includes(l.staffDept));
  if (badOt) {
    return NextResponse.json(
      {
        error: `Overtime is limited to ${OT_ELIGIBLE_DEPTS.join(" and ")} staff — got dept "${badOt.staffDept}" for ${badOt.staffName}.`,
      },
      { status: 400 },
    );
  }

  let next = await updateShadowEvent(eventKey, {
    hr: { ...shadow.hr, mealTicks, overtime },
  });

  // Only canEditHr users can mark HR complete; a Finance Lead OT edit
  // must not implicitly close the HR block on them. The "event
  // confirmed" fan-out that used to fire here has been removed
  // (see lib/event-notifications.ts) pending the notification rewrite.
  if (body.complete === true && canMealOrComplete) {
    next = await markHrComplete(eventKey, user.id);
  }

  const mealCount = Object.values(mealTicks).reduce(
    (n, t) => n + (t.am ? 1 : 0) + (t.pm ? 1 : 0),
    0,
  );
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user,
    eventId: bookingId,
    details: `HR saved (${mealCount} meal ticks, ${overtime.length} OT rows${
      body.complete && canMealOrComplete ? " + marked complete" : ""
    }; eventlyStatus → ${next.eventlyStatus})`,
  });
  return NextResponse.json({ shadow: next });
}
