import type {
  AuthorityApproval,
  DeptRoster,
  GamesSelection,
  InventoryDateRange,
  ShadowDeptKey,
  ShadowEventEventlyStatus,
  ShadowEventRecord,
} from "./shadow-events-types";
import { query } from "./db";
import {
  isFullyLocked,
  isWritableUnderApproval,
  type EventApprovalWorkflow,
  type WriteScope,
} from "./approval";
import { orderedDepartmentNames } from "./org-store";

/**
 * Evently event records ("shadow events") — the Evently-only state layered
 * on top of a Sheet event: department rosters, HR meal ticks / OT, Sales
 * blocks, inventory dates and the Manager approval lock.
 *
 * Stored in PostgreSQL (table event_records), ONE record per logical event:
 * keyed by the Magnet EventID, so every ServiceBookings row of that event
 * shares the same rosters / approval no matter which booking link was used.
 * Bookings without an EventID fall back to their BookingID.
 *
 * Reads come from a per-process cache loaded at start-up (lib/db-init.ts);
 * every write is awaited against Postgres before the cache changes.
 */

const g = globalThis as unknown as {
  __kristal_shadow_events?: Map<string, ShadowEventRecord>;
};

/** Pre-Nov-2026 roster blocks were keyed by fixed codes. Rosters are now
 *  keyed by the registered Department name; old keys are renamed on read. */
const LEGACY_ROSTER_KEY: Record<string, string> = {
  SALES: "Sales",
  FINANCE: "Finance",
  TECH: "Technical",
  IT: "IT",
  CCM: "CCM",
  HR: "HR",
};

function migrateRecord(input: ShadowEventRecord): ShadowEventRecord {
  let rec = input;
  // Legacy single-step Manager approval → two-stage workflow.
  if (!rec.approvalWorkflow && rec.approval?.approved) {
    const actor = {
      userId: rec.approval.updatedByUserId,
      name: rec.approval.updatedByName,
      at: rec.approval.updatedAt,
    };
    rec = {
      ...rec,
      approvalWorkflow: {
        stage: "FULLY_APPROVED",
        secondApproval: actor,
        history: [{ action: "SECOND_APPROVED", by: actor, note: "Approved under the old single-step Manager approval" }],
      },
    };
  }
  const keys = Object.keys(rec.rosterByDept ?? {});
  if (!keys.some((k) => k in LEGACY_ROSTER_KEY && LEGACY_ROSTER_KEY[k] !== k)) return rec;
  const next: ShadowEventRecord["rosterByDept"] = {};
  for (const [k, v] of Object.entries(rec.rosterByDept)) {
    const name = LEGACY_ROSTER_KEY[k] ?? k;
    if (v) next[name] = v;
  }
  return { ...rec, rosterByDept: next };
}

function store(): Map<string, ShadowEventRecord> {
  if (!g.__kristal_shadow_events) throw new Error("Evently database not loaded yet (event records).");
  return g.__kristal_shadow_events;
}

/** Load every event record from Postgres into the read cache. */
export async function loadEventRecordsFromDb(): Promise<void> {
  const rows = await query<{ data: ShadowEventRecord }>("SELECT data FROM event_records");
  g.__kristal_shadow_events = new Map(rows.map((r) => {
    const rec = migrateRecord(r.data);
    return [rec.eventKey, rec];
  }));
}

/** Upsert one record (Postgres first, then cache). */
async function saveRecord(rec: ShadowEventRecord): Promise<ShadowEventRecord> {
  await query(
    `INSERT INTO event_records (event_key, evently_status, approved, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (event_key) DO UPDATE SET evently_status = EXCLUDED.evently_status,
       approved = EXCLUDED.approved, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [rec.eventKey, rec.eventlyStatus, rec.approvalWorkflow?.stage === "FULLY_APPROVED", JSON.stringify(rec), rec.createdAt, rec.updatedAt],
  );
  store().set(rec.eventKey, rec);
  return rec;
}

/** Every registered department, in display order — one roster card each. */
export function rosterDepartmentNames(): string[] {
  return orderedDepartmentNames();
}

/** Cascade a department rename into every roster block key. */
export async function renameRosterDepartment(oldName: string, newName: string): Promise<void> {
  for (const rec of Array.from(store().values())) {
    const block = rec.rosterByDept[oldName];
    if (!block) continue;
    const next = { ...rec.rosterByDept };
    delete next[oldName];
    next[newName] = block;
    await saveRecord({ ...rec, rosterByDept: next, updatedAt: new Date().toISOString() });
  }
}

/** Replace the event's approval workflow (lib/approval.ts). The caller
 *  (app/api/kotg/[bookingId]/approval) owns the transition rules. */
export async function setApprovalWorkflow(
  eventKey: string,
  workflow: EventApprovalWorkflow,
): Promise<ShadowEventRecord> {
  return updateShadowEvent(eventKey, { approvalWorkflow: workflow });
}

/** True when nothing on the event may be changed: submitted, partially or
 *  fully approved. (PENDING_RESOLVE unlocks individual parts — see
 *  isWritableForApproval.) */
export function isEventLocked(eventKey: string): boolean {
  return isFullyLocked(store().get(eventKey)?.approvalWorkflow);
}

/** May this part of the event be written under the current approval stage? */
export function isWritableForApproval(eventKey: string, scope: WriteScope): boolean {
  return isWritableUnderApproval(store().get(eventKey)?.approvalWorkflow, scope);
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function emptyRecord(eventKey: string): ShadowEventRecord {
  const now = new Date().toISOString();
  return {
    eventKey,
    eventlyStatus: "ACTIVE",
    rosterByDept: {},
    hr: { completed: false, mealTicks: {}, overtime: [] },
    finance: { completed: false, lines: [] },
    programFlow: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Fetch the event record. Returns null if it hasn't been
 *  created yet — most callers should use `getOrCreateShadowEvent` instead. */
export function getShadowEvent(eventKey: string): ShadowEventRecord | null {
  return store().get(eventKey) ?? null;
}

/** The event's record, or a fresh empty one (NOT saved — nothing is
 *  written to Postgres until an update helper saves real data). */
export function getOrCreateShadowEvent(eventKey: string): ShadowEventRecord {
  const existing = store().get(eventKey);
  if (existing) return existing;
  // Not written until something is actually saved (updateShadowEvent).
  return emptyRecord(eventKey);
}

/** Applies a partial patch to an existing (or lazily-created) shadow
 *  record, bumps updatedAt, and returns the new object. The patch is
 *  shallow-merged; nested blocks (rosterByDept, hr, finance) should be
 *  replaced wholesale by the caller if being modified. */
export async function updateShadowEvent(
  eventKey: string,
  patch: Partial<Omit<ShadowEventRecord, "eventKey" | "createdAt" | "updatedAt">>,
): Promise<ShadowEventRecord> {
  const current = getOrCreateShadowEvent(eventKey);
  return saveRecord({
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  });
}

/** Read a single department's roster block — treats a missing dept as an
 *  empty, not-yet-started block so callers don't need to null-check. */
export function getDeptRoster(
  eventKey: string,
  deptKey: ShadowDeptKey,
): DeptRoster {
  const shadow = getOrCreateShadowEvent(eventKey);
  return shadow.rosterByDept[deptKey] ?? { status: "DRAFT", completed: false, slots: [], staff: [] };
}

/** Wholesale-replace one department's roster block and recompute the
 *  overall eventlyStatus. Returns the updated record. */
export async function setDeptRoster(
  eventKey: string,
  deptKey: ShadowDeptKey,
  roster: DeptRoster,
): Promise<ShadowEventRecord> {
  const current = getOrCreateShadowEvent(eventKey);
  const nextRosterByDept: ShadowEventRecord["rosterByDept"] = {
    ...current.rosterByDept,
    [deptKey]: roster,
  };
  const nextEventlyStatus = computeEventlyStatus({
    ...current,
    rosterByDept: nextRosterByDept,
  });
  return updateShadowEvent(eventKey, {
    rosterByDept: nextRosterByDept,
    eventlyStatus: nextEventlyStatus,
  });
}

/** Marks the "booking is now Active — everyone was notified" flag. Idempotent:
 *  a second call with the same eventKey is a no-op, so the calling code can
 *  safely re-run on every Sheet refetch. Returns true when the flag was set
 *  this call (caller then fires the notification fan-out); false when
 *  already set. */
export async function markActiveNotified(eventKey: string): Promise<boolean> {
  const current = getOrCreateShadowEvent(eventKey);
  if (current.activeNotifiedAt) return false;
  await updateShadowEvent(eventKey, { activeNotifiedAt: new Date().toISOString() });
  return true;
}

/** Same shape as markActiveNotified, but for the confirmed-event fan-out
 *  that fires on the transition to PUBLISHED. Idempotent: caller can
 *  re-run on every Sheet refetch and the fan-out only fires once. */
export async function markConfirmedNotified(eventKey: string): Promise<boolean> {
  const current = getOrCreateShadowEvent(eventKey);
  if (current.confirmedNotifiedAt) return false;
  await updateShadowEvent(eventKey, { confirmedNotifiedAt: new Date().toISOString() });
  return true;
}

/** Flags HR's block complete and advances the workflow. Idempotent. */
export async function markHrComplete(
  eventKey: string,
  userId: string,
): Promise<ShadowEventRecord> {
  const current = getOrCreateShadowEvent(eventKey);
  if (current.hr.completed) return current;
  const next: ShadowEventRecord = {
    ...current,
    hr: {
      ...current.hr,
      completed: true,
      completedAt: new Date().toISOString(),
      completedByUserId: userId,
    },
  };
  return updateShadowEvent(eventKey, {
    hr: next.hr,
    eventlyStatus: computeEventlyStatus(next),
  });
}

/** Flags Finance Lead's block complete and advances the workflow to
 *  PUBLISHED. Idempotent. */
export async function markFinanceComplete(
  eventKey: string,
  userId: string,
): Promise<ShadowEventRecord> {
  const current = getOrCreateShadowEvent(eventKey);
  if (current.finance.completed) return current;
  const next: ShadowEventRecord = {
    ...current,
    finance: {
      ...current.finance,
      completed: true,
      completedAt: new Date().toISOString(),
      completedByUserId: userId,
    },
  };
  return updateShadowEvent(eventKey, {
    finance: next.finance,
    eventlyStatus: computeEventlyStatus(next),
  });
}

/** Wholesale-replace the authority-approval block on this booking's
 *  shadow record, stamping updatedAt/updatedByUserId. The caller
 *  (/api/kotg/[eventKey]/authority-approval) owns the auth check — this
 *  helper trusts the input shape. */
export async function setAuthorityApproval(
  eventKey: string,
  approval: AuthorityApproval,
  userId: string,
): Promise<ShadowEventRecord> {
  return updateShadowEvent(eventKey, {
    authorityApproval: {
      ...approval,
      updatedAt: new Date().toISOString(),
      updatedByUserId: userId,
    },
  });
}

/** Wholesale-replace the games selection on this booking's shadow
 *  record, stamping updatedAt/updatedByUserId. Pass an empty
 *  selectedGames array (or call clearGamesSelection below) to clear.
 *  Caller owns the auth check. */
export async function setGamesSelection(
  eventKey: string,
  selection: GamesSelection,
  userId: string,
): Promise<ShadowEventRecord> {
  return updateShadowEvent(eventKey, {
    games: {
      ...selection,
      updatedAt: new Date().toISOString(),
      updatedByUserId: userId,
    },
  });
}

/** Explicitly clear the games selection — stamps updatedAt/userId so
 *  the audit trail reflects the "I cleared this" event, rather than
 *  silently leaving the field undefined (which would be
 *  indistinguishable from "never set"). */
export async function clearGamesSelection(
  eventKey: string,
  userId: string,
): Promise<ShadowEventRecord> {
  return updateShadowEvent(eventKey, {
    games: {
      selectedGames: [],
      updatedAt: new Date().toISOString(),
      updatedByUserId: userId,
    },
  });
}

/** Wholesale-replace the inventory date-range override on this booking's
 *  shadow record, stamping updatedAt/updatedByUserId. Pass an object
 *  with empty strings / undefined for start/end to effectively clear
 *  one or both bounds; the UI surfaces fall back to the Sheet's own
 *  StartDate/EndDate for any empty bound. Caller owns the auth check. */
export async function setInventoryDates(
  eventKey: string,
  dates: Pick<InventoryDateRange, "start" | "end">,
  userId: string,
): Promise<ShadowEventRecord> {
  // Normalise blank strings to undefined so the stored shape stays clean.
  const start = dates.start?.trim() || undefined;
  const end = dates.end?.trim() || undefined;
  return updateShadowEvent(eventKey, {
    inventoryDates: {
      start,
      end,
      updatedAt: new Date().toISOString(),
      updatedByUserId: userId,
    },
  });
}

/** Derives the Evently workflow status from the record's completion flags.
 *  Called on every roster/HR write so the status is always in sync with
 *  the underlying data — no separate "advance workflow" step to forget.
 *
 *  Workflow is: MANAGERS all done → HR_UNLOCKED; +HR done → PUBLISHED.
 *  Finance was removed from the workflow (other-cost tracking now lives
 *  outside Evently), so HR's "Mark complete" is the terminal step.
 *
 *  `record.finance.completed` is retained on the type for schema
 *  compatibility but no longer affects the derived status. */
export function computeEventlyStatus(record: ShadowEventRecord): ShadowEventEventlyStatus {
  // A dept counts as "done" only when `completed === true` AND it
  // actually has at least one slot. The API write path already enforces
  // this invariant (see app/api/kotg/[eventKey]/roster/route.ts — a
  // save with 0 slots forces completed back to false), but adding the
  // belt-and-braces check here protects against any legacy records
  // written before that enforcement landed, where `completed: true` may
  // have persisted alongside an emptied slots array.
  // Departments are dynamic now (Organization page), and not every
  // department staffs every event — so "Managers done" means: at least
  // one department roster is complete, and every department that STARTED
  // a roster (has shifts) has completed it.
  const blocks = Object.values(record.rosterByDept).filter(
    (r): r is NonNullable<typeof r> => !!r,
  );
  const started = blocks.filter((r) => r.slots.length > 0 || r.staff.length > 0);
  const managersStarted = started.length > 0;
  const managersDone =
    blocks.some((r) => r.completed === true && r.slots.length > 0) &&
    started.every((r) => r.completed === true && r.slots.length > 0);

  if (record.hr.completed) return "PUBLISHED";
  if (managersDone) return "HR_UNLOCKED";
  if (managersStarted) return "MANAGERS_IN_PROGRESS";
  return "ACTIVE";
}

/** ID generator exported for callers that build sub-records (roster slots,
 *  HR lines, finance lines) client-side and want a consistent format. */
export function shadowMakeId(prefix: string): string {
  return makeId(prefix);
}

/** Read-only iteration over all shadow records — used by dashboards that
 *  need to layer Evently state over the Sheet-sourced booking list. */
export function listShadowEvents(): ShadowEventRecord[] {
  return Array.from(store().values());
}
