import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { eventKeyOrError } from "@/lib/event-lock";
import { canEditDept } from "@/lib/kotg-permissions";
import {
  getOrCreateShadowEvent,
  isEventLocked,
  setDeptRoster,
} from "@/lib/shadow-events";
import type { DeptRoster } from "@/lib/shadow-events-types";
import { getDepartmentByName } from "@/lib/org-store";
import { logAudit } from "@/lib/store";

/**
 * PUT — replace one department's roster block on this booking's shadow
 *      record. The body specifies which dept and the full block (slots +
 *      staff + optional `completed` flag). Full-replace rather than
 *      patch: keeps the wire simple and mirrors how the client edits
 *      the block as a single form.
 *
 *      Auth: caller must hold canEditDept for the target dept at the
 *      record's current eventlyStatus.
 *
 *      The shadow store recomputes eventlyStatus on every write, so the
 *      client just needs to send the block; workflow advancement is
 *      automatic when the last Manager block flips `completed: true`.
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

  const body = (await req.json().catch(() => ({}))) as {
    deptKey?: string;
    roster?: Partial<DeptRoster>;
  };
  const dept = typeof body.deptKey === "string" ? getDepartmentByName(body.deptKey) : null;
  if (!dept) {
    return NextResponse.json(
      { error: "deptKey must be a registered department name." },
      { status: 400 },
    );
  }
  const deptKey = dept.name;
  if (isEventLocked(eventKey)) {
    return NextResponse.json(
      { error: "This event is approved and locked. A Manager must revoke approval first." },
      { status: 423 },
    );
  }

  const shadow = getOrCreateShadowEvent(eventKey);
  if (!canEditDept(user, deptKey, shadow.eventlyStatus)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Normalise the incoming block — defensive against a client that
  // omits arrays. Completed is intentionally accepted as boolean-or-
  // undefined so the client can save intermediate progress without
  // flipping the flag ("Save Draft" vs "Mark complete" in the UI).
  const existing = shadow.rosterByDept[deptKey];
  const slots = Array.isArray(body.roster?.slots) ? body.roster!.slots : [];
  const staff = Array.isArray(body.roster?.staff) ? body.roster!.staff : [];
  // Enforce the invariant "a dept with no slots can't be complete". This
  // guards the case where a Manager marks the roster complete with
  // slots in place, then later deletes all slots via Save Changes — the
  // client may still send `completed: true` because the UI preserves it,
  // but a roster with nothing in it must not count toward the workflow
  // (computeEventlyStatus reads the completed flag to decide whether
  // Managers are done, so an "empty but completed" dept would wrongly
  // unlock HR). Downgrade back to DRAFT and drop the completion stamps.
  const isCompleted = body.roster?.completed === true && slots.length > 0;
  const nextBlock: DeptRoster = {
    status: isCompleted ? "PUBLISHED" : "DRAFT",
    completed: isCompleted,
    slots,
    staff,
  };
  if (isCompleted) {
    // Managers are allowed to keep editing a completed/published roster
    // (last-minute corrections) — preserve the ORIGINAL completion
    // timestamp/actor rather than re-stamping "now" on every subsequent
    // save, so the audit trail still reflects when it was first published.
    nextBlock.completedAt = existing?.completedAt ?? new Date().toISOString();
    nextBlock.completedByUserId = existing?.completedByUserId ?? user.id;
  }

  const updated = await setDeptRoster(eventKey, deptKey, nextBlock);
  const emptiedWhilePublished =
    existing?.completed === true && !isCompleted && slots.length === 0;
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user,
    eventId: bookingId,
    details: `Dept ${deptKey} roster ${
      nextBlock.completed
        ? existing?.completed
          ? "updated (already published)"
          : "completed"
        : emptiedWhilePublished
          ? "reverted to draft (all shifts removed)"
          : "saved as draft"
    } (eventlyStatus → ${updated.eventlyStatus})`,
  });
  return NextResponse.json({ shadow: updated });
}
