import type {
  AuthorityApproval,
  DeptRoster,
  GamesSelection,
  InventoryDateRange,
  ShadowDeptKey,
  ShadowEventEventlyStatus,
  ShadowEventRecord,
} from "./shadow-events-types";
import { loadSnapshot, registerSnapshot } from "./persist";
import { orderedDepartmentNames } from "./org-store";

/**
 * In-memory store for shadow event records — the Evently-only fields layered
 * on top of Sheet bookings. See lib/shadow-events-types.ts for the shape,
 * and lib/google-sheets.ts for the Sheet side of the join.
 *
 * globalThis-anchored to survive Next.js dev-mode HMR (same pattern as
 * lib/store.ts, lib/better-auth.ts, lib/google-sheets.ts).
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

function migrateRecord(rec: ShadowEventRecord): ShadowEventRecord {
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
  if (!g.__kristal_shadow_events) {
    const map = new Map<string, ShadowEventRecord>();
    const snap = loadSnapshot<ShadowEventRecord[]>("shadow-events");
    if (Array.isArray(snap)) for (const r of snap) map.set(r.bookingId, r);
    g.__kristal_shadow_events = map;
  }
  // Idempotent legacy-key migration (covers records created by an older
  // build that are still in the live process).
  for (const [id, rec] of g.__kristal_shadow_events) {
    const m = migrateRecord(rec);
    if (m !== rec) g.__kristal_shadow_events.set(id, m);
  }
  return g.__kristal_shadow_events;
}

registerSnapshot("shadow-events", () =>
  g.__kristal_shadow_events
    ? Array.from(g.__kristal_shadow_events.values())
    : undefined,
);

/** Every registered department, in display order — one roster card each. */
export function rosterDepartmentNames(): string[] {
  return orderedDepartmentNames();
}

/** Cascade a department rename into every roster block key. */
export function renameRosterDepartment(oldName: string, newName: string): void {
  const s = store();
  for (const [id, rec] of s) {
    const block = rec.rosterByDept[oldName];
    if (!block) continue;
    const next = { ...rec.rosterByDept };
    delete next[oldName];
    next[newName] = block;
    s.set(id, { ...rec, rosterByDept: next });
  }
}

/** Set / clear the Manager approval lock on one booking. */
export function setEventApproval(
  bookingId: string,
  approved: boolean,
  actor: { id: string; fullName: string },
): ShadowEventRecord {
  return updateShadowEvent(bookingId, {
    approval: {
      approved,
      updatedAt: new Date().toISOString(),
      updatedByUserId: actor.id,
      updatedByName: actor.fullName,
    },
  });
}

/** True when the booking is Manager-approved and therefore read-only for
 *  everyone. Every write endpoint checks this. */
export function isEventLocked(bookingId: string): boolean {
  return store().get(bookingId)?.approval?.approved === true;
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function emptyRecord(bookingId: string): ShadowEventRecord {
  const now = new Date().toISOString();
  return {
    bookingId,
    eventlyStatus: "ACTIVE",
    rosterByDept: {},
    hr: { completed: false, mealTicks: {}, overtime: [] },
    finance: { completed: false, lines: [] },
    programFlow: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Fetch the shadow record for a booking. Returns null if it hasn't been
 *  created yet — most callers should use `getOrCreateShadowEvent` instead. */
export function getShadowEvent(bookingId: string): ShadowEventRecord | null {
  return store().get(bookingId) ?? null;
}

/** Lazy-init the shadow record on first access. Safe to call from any
 *  read path that expects the record to always exist for an Active
 *  booking — the write happens once, subsequent calls return the cached
 *  object by reference (mutations must go through the update helpers to
 *  bump updatedAt). */
export function getOrCreateShadowEvent(bookingId: string): ShadowEventRecord {
  const existing = store().get(bookingId);
  if (existing) return existing;
  const created = emptyRecord(bookingId);
  store().set(bookingId, created);
  return created;
}

/** Applies a partial patch to an existing (or lazily-created) shadow
 *  record, bumps updatedAt, and returns the new object. The patch is
 *  shallow-merged; nested blocks (rosterByDept, hr, finance) should be
 *  replaced wholesale by the caller if being modified. */
export function updateShadowEvent(
  bookingId: string,
  patch: Partial<Omit<ShadowEventRecord, "bookingId" | "createdAt" | "updatedAt">>,
): ShadowEventRecord {
  const current = getOrCreateShadowEvent(bookingId);
  const next: ShadowEventRecord = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  store().set(bookingId, next);
  return next;
}

/** Read a single department's roster block — treats a missing dept as an
 *  empty, not-yet-started block so callers don't need to null-check. */
export function getDeptRoster(
  bookingId: string,
  deptKey: ShadowDeptKey,
): DeptRoster {
  const shadow = getOrCreateShadowEvent(bookingId);
  return shadow.rosterByDept[deptKey] ?? { status: "DRAFT", completed: false, slots: [], staff: [] };
}

/** Wholesale-replace one department's roster block and recompute the
 *  overall eventlyStatus. Returns the updated record. */
export function setDeptRoster(
  bookingId: string,
  deptKey: ShadowDeptKey,
  roster: DeptRoster,
): ShadowEventRecord {
  const current = getOrCreateShadowEvent(bookingId);
  const nextRosterByDept: ShadowEventRecord["rosterByDept"] = {
    ...current.rosterByDept,
    [deptKey]: roster,
  };
  const nextEventlyStatus = computeEventlyStatus({
    ...current,
    rosterByDept: nextRosterByDept,
  });
  return updateShadowEvent(bookingId, {
    rosterByDept: nextRosterByDept,
    eventlyStatus: nextEventlyStatus,
  });
}

/** Marks the "booking is now Active — everyone was notified" flag. Idempotent:
 *  a second call with the same bookingId is a no-op, so the calling code can
 *  safely re-run on every Sheet refetch. Returns true when the flag was set
 *  this call (caller then fires the notification fan-out); false when
 *  already set. */
export function markActiveNotified(bookingId: string): boolean {
  const current = getOrCreateShadowEvent(bookingId);
  if (current.activeNotifiedAt) return false;
  updateShadowEvent(bookingId, { activeNotifiedAt: new Date().toISOString() });
  return true;
}

/** Same shape as markActiveNotified, but for the confirmed-event fan-out
 *  that fires on the transition to PUBLISHED. Idempotent: caller can
 *  re-run on every Sheet refetch and the fan-out only fires once. */
export function markConfirmedNotified(bookingId: string): boolean {
  const current = getOrCreateShadowEvent(bookingId);
  if (current.confirmedNotifiedAt) return false;
  updateShadowEvent(bookingId, { confirmedNotifiedAt: new Date().toISOString() });
  return true;
}

/** Flags HR's block complete and advances the workflow. Idempotent. */
export function markHrComplete(
  bookingId: string,
  userId: string,
): ShadowEventRecord {
  const current = getOrCreateShadowEvent(bookingId);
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
  return updateShadowEvent(bookingId, {
    hr: next.hr,
    eventlyStatus: computeEventlyStatus(next),
  });
}

/** Flags Finance Lead's block complete and advances the workflow to
 *  PUBLISHED. Idempotent. */
export function markFinanceComplete(
  bookingId: string,
  userId: string,
): ShadowEventRecord {
  const current = getOrCreateShadowEvent(bookingId);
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
  return updateShadowEvent(bookingId, {
    finance: next.finance,
    eventlyStatus: computeEventlyStatus(next),
  });
}

/** Wholesale-replace the authority-approval block on this booking's
 *  shadow record, stamping updatedAt/updatedByUserId. The caller
 *  (/api/kotg/[bookingId]/authority-approval) owns the auth check — this
 *  helper trusts the input shape. */
export function setAuthorityApproval(
  bookingId: string,
  approval: AuthorityApproval,
  userId: string,
): ShadowEventRecord {
  return updateShadowEvent(bookingId, {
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
export function setGamesSelection(
  bookingId: string,
  selection: GamesSelection,
  userId: string,
): ShadowEventRecord {
  return updateShadowEvent(bookingId, {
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
export function clearGamesSelection(
  bookingId: string,
  userId: string,
): ShadowEventRecord {
  return updateShadowEvent(bookingId, {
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
export function setInventoryDates(
  bookingId: string,
  dates: Pick<InventoryDateRange, "start" | "end">,
  userId: string,
): ShadowEventRecord {
  // Normalise blank strings to undefined so the stored shape stays clean.
  const start = dates.start?.trim() || undefined;
  const end = dates.end?.trim() || undefined;
  return updateShadowEvent(bookingId, {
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
  // this invariant (see app/api/kotg/[bookingId]/roster/route.ts — a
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

/** Bulk-purge shadow records whose bookingIds are no longer present in
 *  the Sheet. Called opportunistically after a Sheet refresh — the Sales
 *  team occasionally deletes bookings; we shouldn't hold orphan Evently
 *  state indefinitely. */
export function purgeMissingShadowEvents(activeBookingIds: Set<string>): number {
  // An empty Sheet response (API hiccup, filtered view, wrong range) must
  // never be read as "every booking was deleted" — that used to wipe
  // every roster in one page load.
  if (activeBookingIds.size === 0) return 0;
  const s = store();
  let removed = 0;
  for (const [id, rec] of s) {
    // Only garbage-collect EMPTY records. Anything people actually
    // entered (rosters, HR ticks, approval, Sales blocks) is kept even if
    // the booking disappears from the Sheet.
    const hasData =
      Object.values(rec.rosterByDept ?? {}).some(
        (r) => !!r && (r.slots.length > 0 || r.staff.length > 0),
      ) ||
      Object.keys(rec.hr?.mealTicks ?? {}).length > 0 ||
      (rec.hr?.overtime?.length ?? 0) > 0 ||
      !!rec.approval ||
      !!rec.authorityApproval ||
      !!rec.games ||
      !!rec.inventoryDates;
    if (hasData) continue;
    if (!activeBookingIds.has(id)) {
      s.delete(id);
      removed += 1;
    }
  }
  return removed;
}

/** Read-only iteration over all shadow records — used by dashboards that
 *  need to layer Evently state over the Sheet-sourced booking list. */
export function listShadowEvents(): ShadowEventRecord[] {
  return Array.from(store().values());
}
