import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  canSubmitForApproval,
  canWriteDepartment,
  ruleRoleOf,
  type RuleRole,
} from "@/lib/permissions";
import { eventKeyOrError } from "@/lib/event-lock";
import {
  getOrCreateShadowEvent,
  rosterDepartmentNames,
  setApprovalWorkflow,
} from "@/lib/shadow-events";
import { getAllUsers, logAudit, pushNotificationTo } from "@/lib/store";
import { getKotgBookingsWithClients } from "@/lib/google-sheets";
import { kotgDisplayTitle } from "@/lib/kotg-projection";
import {
  allDeptRostersDone,
  isDeptRosterDone,
  resolveItemOptions,
  stageOf,
  type ApprovalActor,
  type EventApprovalWorkflow,
  type ResolveItem,
} from "@/lib/approval";
import type { Notification, User } from "@/lib/types";
import { alertRecipients, emailAlert } from "@/lib/notification-settings";
import type { AlertAction } from "@/lib/notification-rules";

/**
 * POST — two-stage approval workflow (lib/approval.ts). Body:
 *
 *   { action: "submit" }      Sales Admin / Super Admin, when every
 *                             department card is green (DRAFT, or PENDING_
 *                             RESOLVE with every item resolved)
 *                             → PENDING_FIRST, First Approvers notified.
 *   { action: "accept" }      First Approver on PENDING_FIRST → PARTIALLY_
 *                             APPROVED (Second Approvers notified); Second
 *                             Approver on PARTIALLY_APPROVED → FULLY_APPROVED.
 *   { action: "reject", reason, itemKeys }
 *                             The approver whose turn it is → PENDING_RESOLVE;
 *                             the responsible departments' Admins notified,
 *                             only the ticked parts unlock for them.
 *   { action: "resolve", itemKey }
 *                             An Admin of the item's department (or Super
 *                             Admin) marks one item resolved; it locks again.
 *   { action: "submitDept", department }
 *                             That department's Admin (or Super Admin), once
 *                             all its items are resolved and its card is
 *                             green, submits its part. When the last
 *                             responsible department submits → PENDING_FIRST,
 *                             First Approvers notified.
 *   { action: "revoke" }      Either approver on FULLY_APPROVED → DRAFT
 *                             (unlocked), as the old Manager "Revoke".
 *
 * Who is notified follows Settings → Notifications (lib/notification-
 * settings.ts); the person who submitted the event (and, once fully
 * approved, the 1st Approver who approved it) are always kept informed.
 * Email only goes out when the action's Email box is ticked AND
 * EMAIL_NOTIFICATIONS_ENABLED is on.
 */

type Action = "submit" | "accept" | "reject" | "resolve" | "submitDept" | "revoke";

function err(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

type NotifyInput = Omit<Notification, "id" | "createdAt" | "recipientUserId">;

/** In-app notification to each recipient not already notified in this
 *  request (`sent`), then the alert's email when its Email box is ticked. */
async function notify(
  sent: Set<string>,
  recipients: Array<User | string | undefined>,
  except: string,
  input: NotifyInput,
  alert?: AlertAction,
) {
  const byId = new Map(getAllUsers().map((u) => [u.id, u]));
  const users: User[] = [];
  for (const r of recipients) {
    const id = typeof r === "string" ? r : r?.id;
    if (!id || id === except || sent.has(id)) continue;
    sent.add(id);
    const u = typeof r === "string" ? byId.get(id) : r;
    await pushNotificationTo(id, input);
    if (u) users.push(u);
  }
  if (alert) await emailAlert(alert, users, input);
}

/** Split an alert's recipients: those whose role acts on it next get the
 *  request message, everyone else the FYI. */
function splitByRole(users: User[], role: RuleRole): [User[], User[]] {
  return [users.filter((u) => ruleRoleOf(u) === role), users.filter((u) => ruleRoleOf(u) !== role)];
}

async function eventNameFor(bookingId: string): Promise<string> {
  try {
    const all = await getKotgBookingsWithClients();
    const b = all.find((x) => x.booking.BookingID === bookingId);
    if (b) return b.event?.EventName?.trim() || kotgDisplayTitle(b);
  } catch {
    // Name is cosmetic — fall through.
  }
  return `Booking ${bookingId}`;
}

// Approval actions run one at a time (single server process), so a double
// click or two open tabs can't both pass the stage check and send the same
// alert twice — the second request sees the new stage and gets a 409.
const g = globalThis as unknown as { __kristal_approval_chain?: Promise<unknown> };

export async function POST(
  req: Request,
  ctx: { params: Promise<{ bookingId: string }> },
) {
  // Wait for the previous action, but never more than 20 s, so one stuck
  // request (e.g. a slow Sheet fetch) can't block every approval after it.
  const prev = g.__kristal_approval_chain ?? Promise.resolve();
  const waited = Promise.race([prev, new Promise((r) => setTimeout(r, 20_000))]);
  const run = waited.then(() => handle(req, ctx));
  g.__kristal_approval_chain = run.catch(() => {});
  return run;
}

async function handle(
  req: Request,
  { params }: { params: Promise<{ bookingId: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!user) return err("Unauthenticated", 401);
  const { bookingId } = await params;
  const body = (await req.json().catch(() => ({}))) as {
    action?: unknown;
    reason?: unknown;
    itemKeys?: unknown;
    itemKey?: unknown;
    department?: unknown;
  };
  const action = body.action as Action;
  if (!["submit", "accept", "reject", "resolve", "submitDept", "revoke"].includes(action)) {
    return err("Unknown action.", 400);
  }

  const resolved = await eventKeyOrError(bookingId);
  if (resolved.error) return resolved.error;
  const eventKey = resolved.eventKey;

  const shadow = getOrCreateShadowEvent(eventKey);
  const current: EventApprovalWorkflow = shadow.approvalWorkflow ?? { stage: "DRAFT", history: [] };
  const stage = stageOf(current);
  const role = ruleRoleOf(user);
  const now = new Date().toISOString();
  const me: ApprovalActor = { userId: user.id, name: user.fullName, at: now };
  const departments = rosterDepartmentNames();
  const eventName = await eventNameFor(bookingId);
  const link = { eventId: bookingId };

  let next: EventApprovalWorkflow;
  let audit: string;
  // Notifications go out only after the new stage is saved.
  const outbox: Array<() => Promise<void>> = [];
  const sent = new Set<string>();
  const queue = (
    recipients: Array<User | string | undefined>,
    except: string,
    input: NotifyInput,
    alert?: AlertAction,
  ) => {
    outbox.push(() => notify(sent, recipients, except, input, alert));
  };
  /** "Pending Approval" alert (submit, or resubmit after Pending Resolve). */
  const queuePendingApproval = (requestBody: string, resubmitted: boolean) => {
    const [approvers, others] = splitByRole(alertRecipients("PENDING_APPROVAL"), "FIRST_APPROVER");
    queue(approvers, user.id, {
      kind: "APPROVAL_REQUEST",
      title: `Approval requested${resubmitted ? " (resubmitted)" : ""}: ${eventName}`,
      body: requestBody,
      approverStage: "FIRST_APPROVER",
      ...link,
    }, "PENDING_APPROVAL");
    queue(others, user.id, {
      kind: "EVENT_UPDATED",
      title: `Pending approval: ${eventName}`,
      body: resubmitted
        ? "Every responsible department resolved its items. The event is back with the 1st Approver."
        : `${user.fullName} submitted this event for approval. It's now with the 1st Approver.`,
      ...link,
    }, "PENDING_APPROVAL");
  };

  switch (action) {
    case "submit": {
      if (!canSubmitForApproval(user)) {
        return err("Only Sales Admins and Super Admins can submit an event for approval.", 403);
      }
      if (stage !== "DRAFT") {
        return err(
          stage === "PENDING_RESOLVE"
            ? "This event is Pending Resolve — each responsible department submits its own part."
            : "This event has already been submitted for approval.",
          409,
        );
      }
      if (!allDeptRostersDone(shadow.rosterByDept, departments)) {
        return err("Every department card must be complete (green) before submitting.", 409);
      }
      next = {
        ...current,
        stage: "PENDING_FIRST",
        submitted: me,
        firstApproval: undefined,
        secondApproval: undefined,
        history: [...current.history, { action: "SUBMITTED", by: me }],
      };
      audit = "Submitted for approval";
      queuePendingApproval(
        `${user.fullName} submitted this event for approval. Please review it and provide the first approval.`,
        false,
      );
      break;
    }

    case "accept":
    case "reject": {
      const turn =
        stage === "PENDING_FIRST" ? "FIRST_APPROVER" : stage === "PARTIALLY_APPROVED" ? "SECOND_APPROVER" : null;
      if (!turn) return err("This event isn't waiting for an approval.", 409);
      if (role !== turn) {
        return err(
          turn === "FIRST_APPROVER"
            ? "This event is waiting for the First Approver."
            : "This event is waiting for the Second Approver.",
          403,
        );
      }
      const stageWord = turn === "FIRST_APPROVER" ? "first" : "second";

      if (action === "accept") {
        if (turn === "FIRST_APPROVER") {
          next = {
            ...current,
            stage: "PARTIALLY_APPROVED",
            firstApproval: me,
            history: [...current.history, { action: "FIRST_APPROVED", by: me }],
          };
          audit = "First approval accepted — Partially Approved";
          const [second, others] = splitByRole(alertRecipients("PARTIALLY_APPROVED"), "SECOND_APPROVER");
          queue(second, user.id, {
            kind: "APPROVAL_REQUEST",
            title: `Second approval needed: ${eventName}`,
            body: `${user.fullName} gave the first approval. Please review the event and provide the second approval.`,
            approverStage: "SECOND_APPROVER",
            ...link,
          }, "PARTIALLY_APPROVED");
          queue(others, user.id, {
            kind: "APPROVAL_GRANTED",
            title: `Partially approved: ${eventName}`,
            body: `${user.fullName} gave the first approval. It's now with the Second Approver.`,
            ...link,
          }, "PARTIALLY_APPROVED");
          // Submitter kept informed in-app (no email unless they're a target).
          queue([current.submitted?.userId], user.id, {
            kind: "APPROVAL_GRANTED",
            title: `Partially approved: ${eventName}`,
            body: `${user.fullName} gave the first approval. It's now with the Second Approver.`,
            ...link,
          });
        } else {
          next = {
            ...current,
            stage: "FULLY_APPROVED",
            secondApproval: me,
            history: [...current.history, { action: "SECOND_APPROVED", by: me }],
          };
          audit = "Second approval accepted — Fully Approved";
          const fully = {
            kind: "APPROVAL_GRANTED" as const,
            title: `Fully approved: ${eventName}`,
            body: `${user.fullName} gave the second approval. The event is fully approved and locked.`,
            ...link,
          };
          queue(alertRecipients("FULLY_APPROVED"), user.id, fully, "FULLY_APPROVED");
          // Submitter + 1st Approver kept informed in-app (no email unless targets).
          queue([current.submitted?.userId, current.firstApproval?.userId], user.id, fully);
        }
        break;
      }

      // Reject
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason) return err("Please give a reason.", 400);
      if (reason.length > 2000) return err("Reason is too long (2000 characters max).", 400);
      const keys = Array.isArray(body.itemKeys)
        ? Array.from(new Set(body.itemKeys.filter((k): k is string => typeof k === "string")))
        : [];
      if (keys.length === 0) return err("Tick at least one item to resolve.", 400);
      const options = new Map(resolveItemOptions(departments).map((o) => [o.key, o]));
      const items: ResolveItem[] = [];
      for (const k of keys) {
        const opt = options.get(k);
        if (!opt) return err(`Unknown item "${k}".`, 400);
        items.push({ ...opt });
      }
      // Keep modal order.
      const order = Array.from(options.keys());
      items.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

      next = {
        ...current,
        stage: "PENDING_RESOLVE",
        rejection: {
          stage: turn === "FIRST_APPROVER" ? "FIRST" : "SECOND",
          reason,
          items,
          by: me,
        },
        history: [
          ...current.history,
          { action: "REJECTED", by: me, note: `${reason} — items: ${items.map((i) => i.label).join(", ")}` },
        ],
      };
      audit = `Approval request rejected at ${stageWord} approval — Pending Resolve (${items.map((i) => i.label).join(", ")})`;

      const byDept = new Map<string, ResolveItem[]>();
      for (const i of items) byDept.set(i.department, [...(byDept.get(i.department) ?? []), i]);
      for (const [dept, list] of byDept) {
        const magnet = list.some((i) => i.key === "booking" || i.key === "client");
        queue(alertRecipients("PENDING_RESOLVE", { departments: [dept] }), user.id, {
          kind: "APPROVAL_DENIED",
          title: `Items to resolve: ${eventName}`,
          body:
            `${user.fullName} rejected the ${stageWord} approval. ${dept} to resolve: ${list.map((i) => i.label).join(", ")}.` +
            (magnet ? " Booking details / Client & Contact are fixed in Magnet." : "") +
            " Mark each item resolved on the event page when done.",
          denialReason: reason,
          ...link,
        }, "PENDING_RESOLVE");
      }
      queue([current.submitted?.userId], user.id, {
        kind: "APPROVAL_DENIED",
        title: `Approval request rejected: ${eventName}`,
        body: `${user.fullName} rejected the ${stageWord} approval. Items to resolve: ${items.map((i) => i.label).join(", ")}.`,
        denialReason: reason,
        ...link,
      });
      break;
    }

    case "resolve": {
      if (stage !== "PENDING_RESOLVE" || !current.rejection) {
        return err("This event has no items to resolve.", 409);
      }
      const key = typeof body.itemKey === "string" ? body.itemKey : "";
      const item = current.rejection.items.find((i) => i.key === key);
      if (!item) return err("Unknown item.", 400);
      if (item.resolved) return err("That item is already resolved.", 409);
      if (!canWriteDepartment(user, item.department)) {
        return err(`Only ${item.department} Admins can resolve "${item.label}".`, 403);
      }
      const items = current.rejection.items.map((i) => (i.key === key ? { ...i, resolved: me } : i));
      next = {
        ...current,
        rejection: { ...current.rejection, items },
        history: [...current.history, { action: "ITEM_RESOLVED", by: me, note: item.label }],
      };
      audit = `Resolved "${item.label}"`;
      break;
    }

    case "submitDept": {
      if (stage !== "PENDING_RESOLVE" || !current.rejection) {
        return err("This event has no items to resolve.", 409);
      }
      const dept = typeof body.department === "string" ? body.department : "";
      const deptItems = current.rejection.items.filter((i) => i.department === dept);
      if (deptItems.length === 0) return err(`${dept || "That department"} has no items to resolve.`, 400);
      if (!canWriteDepartment(user, dept)) {
        return err(`Only ${dept} Admins can submit ${dept}'s part.`, 403);
      }
      if (current.rejection.submittedDepts?.[dept]) return err(`${dept} has already submitted.`, 409);
      if (deptItems.some((i) => !i.resolved)) {
        return err(`Mark every ${dept} item resolved before submitting.`, 409);
      }
      if (!isDeptRosterDone(shadow.rosterByDept[dept])) {
        return err(`The ${dept} roster must be marked complete (green card) before submitting.`, 409);
      }
      const submittedDepts = { ...(current.rejection.submittedDepts ?? {}), [dept]: me };
      const allIn = Array.from(new Set(current.rejection.items.map((i) => i.department))).every(
        (d) => submittedDepts[d],
      );
      const history = [...current.history, { action: "DEPT_SUBMITTED" as const, by: me, note: dept }];
      if (allIn) {
        next = {
          ...current,
          stage: "PENDING_FIRST",
          firstApproval: undefined,
          secondApproval: undefined,
          rejection: { ...current.rejection, submittedDepts },
          history: [...history, { action: "SUBMITTED", by: me, note: "Resubmitted after resolving" }],
        };
        audit = `${dept} submitted its resolved items — all departments in, resubmitted for approval`;
        queuePendingApproval(
          `Every department has resolved the items sent back (${current.rejection.items.map((i) => i.label).join(", ")}). Please review the changes and provide the first approval.`,
          true,
        );
        queue([current.submitted?.userId], user.id, {
          kind: "EVENT_UPDATED",
          title: `Resubmitted for approval: ${eventName}`,
          body: "Every responsible department resolved its items. The event is back with the First Approver.",
          ...link,
        });
      } else {
        next = { ...current, rejection: { ...current.rejection, submittedDepts }, history };
        audit = `${dept} submitted its resolved items for approval`;
      }
      break;
    }

    case "revoke": {
      if (role !== "FIRST_APPROVER" && role !== "SECOND_APPROVER") {
        return err("Only approvers can revoke an approval.", 403);
      }
      if (stage !== "FULLY_APPROVED") return err("Only a fully approved event can be revoked.", 409);
      next = {
        ...current,
        stage: "DRAFT",
        history: [...current.history, { action: "REVOKED", by: me }],
      };
      audit = "Approval revoked — event unlocked";
      queue([current.submitted?.userId], user.id, {
        kind: "EVENT_UPDATED",
        title: `Approval revoked: ${eventName}`,
        body: `${user.fullName} revoked the approval. The event is unlocked for editing and must be submitted again.`,
        ...link,
      });
      break;
    }
  }

  const updated = await setApprovalWorkflow(eventKey, next!);
  for (const send of outbox) await send();
  await logAudit({
    kind: action === "reject" ? "APPROVAL_DENIED" : action === "accept" ? "APPROVAL_GRANTED" : "STATUS_CHANGED",
    actor: user,
    eventId: bookingId,
    details: audit!,
  });
  return NextResponse.json({ ok: true, workflow: updated.approvalWorkflow, eventKey });
}
