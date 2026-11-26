import type { User } from "./types";
import type { ShadowEventEventlyStatus } from "./shadow-events-types";
import {
  canEditEvent,
  canSeeDepartment,
  canWriteDepartment,
  isSuperAdmin,
} from "./permissions";
import { rosterDepartmentNames } from "./shadow-events";

/**
 * Event-page (shadow record) authorisation, built on the department rules
 * in lib/permissions.ts:
 *
 *   - Each registered department owns one roster card. Admins see/edit
 *     only their own department's card; Super Admin sees/edits every card;
 *     Managers and Viewers see every card read-only.
 *   - The HR meal-allowance / OT block is owned by the "HR" department.
 *   - Authority Approval + Optional Games are owned by the "Sales"
 *     department.
 *
 * None of these check the approval lock — callers combine them with
 * lockedResponse / isWritableForApproval (API) or lib/approval.ts (UI).
 */

/** Department names that own the non-roster event blocks. These must match
 *  a registered department name on the Organization page. */
export const OWNER_DEPARTMENT = {
  HR: "HR",
  SALES: "Sales",
} as const;

/** Edit one department's roster card. */
export function canEditDept(
  user: User | null | undefined,
  deptKey: string,
  _eventlyStatus?: ShadowEventEventlyStatus,
): boolean {
  return canWriteDepartment(user, deptKey);
}

/** Roster cards this user sees on the event page, in display order. */
export function visibleDeptKeysForShadow(
  user: User | null | undefined,
  _eventlyStatus?: ShadowEventEventlyStatus,
): string[] {
  return rosterDepartmentNames().filter((d) => canSeeDepartment(user, d));
}

/** Confirmed-event unified roster: editable by anyone who can edit events;
 *  rows are still gated per department by canEditDept. */
export function canEditConfirmedRoster(user: User | null | undefined): boolean {
  return canEditEvent(user);
}

/** HR block (meal ticks): HR-department Admins once the workflow reaches
 *  HR_UNLOCKED, until PUBLISHED — or at any stage while an approver has
 *  sent "Budget Summary" back to resolve (`budgetResolve`). Super Admin
 *  any time. */
export function canEditHr(
  user: User | null | undefined,
  eventlyStatus: ShadowEventEventlyStatus,
  budgetResolve = false,
): boolean {
  if (isSuperAdmin(user)) return true;
  if (!canWriteDepartment(user, OWNER_DEPARTMENT.HR)) return false;
  if (budgetResolve) return true;
  return eventlyStatus === "HR_UNLOCKED" || eventlyStatus === "FINANCE_UNLOCKED";
}

/** HR overtime amounts — same rule as the meal ticks. */
export function canEditHrOvertime(
  user: User | null | undefined,
  eventlyStatus: ShadowEventEventlyStatus,
  budgetResolve = false,
): boolean {
  return canEditHr(user, eventlyStatus, budgetResolve);
}

export function canSeeHrBlock(user: User | null | undefined): boolean {
  return canSeeDepartment(user, OWNER_DEPARTMENT.HR);
}

/** Authority Approval + Optional Games (Sales-owned). */
export function canSeeSalesBlocks(user: User | null | undefined): boolean {
  return canSeeDepartment(user, OWNER_DEPARTMENT.SALES);
}
export function canEditSalesBlocks(user: User | null | undefined): boolean {
  return canWriteDepartment(user, OWNER_DEPARTMENT.SALES);
}

/** Finance block was removed from the workflow; Super Admin only, and only
 *  while the (legacy) FINANCE_UNLOCKED state is current. */
export function canEditFinance(
  user: User | null | undefined,
  eventlyStatus: ShadowEventEventlyStatus,
): boolean {
  return isSuperAdmin(user) && eventlyStatus === "FINANCE_UNLOCKED";
}
