import type { User } from "./types";
import { canSeeDepartment, canWriteDepartment, ruleRoleOf } from "./permissions";
import { orderedDepartmentNames } from "./org-store";

/**
 * Inventory access = department access (see lib/permissions.ts):
 *
 *   Super Admin  sees + edits every department's section.
 *   Admin        sees + edits ONLY their own department's section.
 *   Manager      sees every section, read-only.
 *   Viewer       sees every section, read-only.
 *
 * Per-event ticks are additionally locked when the event is Manager-
 * approved — that check lives with the event endpoints (isEventLocked).
 */

export function canViewInventory(user: User | null | undefined, dept: string): boolean {
  return canSeeDepartment(user, dept);
}

export function canEditInventoryDept(user: User | null | undefined, dept: string): boolean {
  return canWriteDepartment(user, dept);
}

/** Every department section this user may see, in display order. */
export function visibleInventoryDeptsForUser(user: User | null | undefined): string[] {
  return orderedDepartmentNames().filter((d) => canViewInventory(user, d));
}

export function canViewAnyInventoryDept(user: User | null | undefined): boolean {
  return ruleRoleOf(user) !== null && visibleInventoryDeptsForUser(user).length > 0;
}

export function canEditAnyInventoryDept(user: User | null | undefined): boolean {
  return orderedDepartmentNames().some((d) => canEditInventoryDept(user, d));
}
