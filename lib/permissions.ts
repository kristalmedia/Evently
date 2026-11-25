import type { Permission, Role, User } from "./types";

/**
 * Evently access rules (Nov 2026 rewrite).
 *
 * Exactly four roles carry rules. Each user has ONE role (User.role) and
 * ONE department (User.department):
 *
 *   VIEWER       Read-only everywhere. Sees Users / Organization read-only,
 *                Reports, every department's rosters + inventory (read-only).
 *                No Edit buttons, no Settings.
 *   ADMIN        Reads and writes, but only inside their OWN department:
 *                they see and edit only their department's roster card and
 *                inventory section (event page + Inventory page). Sees the
 *                Edit buttons on the Event listing. No Settings; Users and
 *                Organization are read-only.
 *   MANAGER      Read-only like VIEWER, plus approves events
 *                ("Review & Approve" / "Revoke Approval"). An approved event
 *                is locked for EVERY role, Super Admin included.
 *   SUPER_ADMIN  Everything: Settings, manage Users + Organization, edit
 *                every department's forms.
 *
 * Any other role id (legacy SALES_ADMIN etc., or a role IT added on the
 * Organization page that has no rules yet) behaves as VIEWER.
 *
 * This module must stay browser-safe (no server-store imports) — client
 * components import it.
 */

export type RuleRole = "SUPER_ADMIN" | "ADMIN" | "MANAGER" | "VIEWER";

const READ_BASE: Permission[] = [
  "dashboard.view",
  "events.view",
  "calendar.view",
  "notifications.view",
  "reports.view",
  "inventory.view",
  "users.view",
  "org.view",
];

const ROLE_PERMISSIONS: Record<Exclude<RuleRole, "SUPER_ADMIN">, Permission[]> = {
  VIEWER: [...READ_BASE],
  MANAGER: [...READ_BASE, "budget.view", "events.approve"],
  ADMIN: [
    ...READ_BASE,
    "budget.view",
    "events.edit",
    "events.create",
    "inventory.edit",
  ],
};

/** Permissions Super Admin does NOT get through the bypass. Approval is a
 *  Manager-only action per the rules; sign-off is reserved for the three
 *  named approvers (legacy EventConcept flow). */
const SUPER_ADMIN_EXCLUDED: ReadonlySet<Permission> = new Set<Permission>([
  "events.signoff",
  "events.approve",
]);

/** The rule role a user is evaluated as. Unknown / legacy roles → VIEWER. */
export function ruleRoleOf(user: User | null | undefined): RuleRole | null {
  if (!user || user.status === "disabled") return null;
  const r = user.role as string;
  if (r === "SUPER_ADMIN" || r === "ADMIN" || r === "MANAGER" || r === "VIEWER") return r;
  return "VIEWER";
}

/** Kept for call sites that ask "does the user hold role X". Single-role
 *  model: compares the primary role only. */
export function hasRole(user: User | null | undefined, role: Role | string): boolean {
  return !!user && (user.role as string) === role;
}

export function isSuperAdmin(user: User | null | undefined): boolean {
  return ruleRoleOf(user) === "SUPER_ADMIN";
}
export function isAdmin(user: User | null | undefined): boolean {
  return ruleRoleOf(user) === "ADMIN";
}
export function isManager(user: User | null | undefined): boolean {
  return ruleRoleOf(user) === "MANAGER";
}

export function can(user: User | null | undefined, perm: Permission): boolean {
  const rr = ruleRoleOf(user);
  if (!rr) return false;
  if (rr === "SUPER_ADMIN") return !SUPER_ADMIN_EXCLUDED.has(perm);
  return ROLE_PERMISSIONS[rr].includes(perm);
}

export function canViewBudget(user: User | null | undefined): boolean {
  return can(user, "budget.view");
}

// ─── Event-level helpers ────────────────────────────────────────────────────

/** Sees the Edit button on the Event listing / opens the event in Edit mode. */
export function canEditEvent(user: User | null | undefined): boolean {
  return can(user, "events.edit");
}

/** Sees "Review & Approve" / "Revoke Approval" + "Submit Approval". */
export function canApproveEvent(user: User | null | undefined): boolean {
  return can(user, "events.approve");
}

// ─── Department scoping ────────────────────────────────────────────────────

/** Can this user SEE department X's forms (roster card, inventory section)?
 *  Admins are scoped to their own department; Super Admin, Manager and
 *  Viewer see every department (Manager/Viewer read-only). */
export function canSeeDepartment(user: User | null | undefined, dept: string): boolean {
  const rr = ruleRoleOf(user);
  if (!rr) return false;
  if (rr === "ADMIN") return user!.department === dept;
  return true;
}

/** Can this user WRITE department X's forms? Super Admin: any department.
 *  Admin: own department only. Everyone else: never. Callers must also
 *  check the event approval lock where relevant. */
export function canWriteDepartment(user: User | null | undefined, dept: string): boolean {
  const rr = ruleRoleOf(user);
  if (rr === "SUPER_ADMIN") return true;
  if (rr === "ADMIN") return user!.department === dept;
  return false;
}

// ─── Legacy EventConcept sign-off (email-based, unchanged) ─────────────────

const SIGNOFF_EMAILS = new Set(
  [
    "nabil.mahrub@kristal.media",
    "khairuddin.rosli@kristal.media",
    "jenny.malaiali@kristal.media",
  ].map((e) => e.toLowerCase()),
);

export function canSignOff(user: User | null | undefined): boolean {
  if (!user || user.status === "disabled") return false;
  return SIGNOFF_EMAILS.has(user.email.toLowerCase());
}

export type ApproverRole = "FIRST_APPROVER" | "SECOND_APPROVER" | "FINAL_APPROVER";

const EMAIL_TO_ROLE: Record<string, ApproverRole> = {
  "nabil.mahrub@kristal.media": "FIRST_APPROVER",
  "khairuddin.rosli@kristal.media": "SECOND_APPROVER",
  "jenny.malaiali@kristal.media": "FINAL_APPROVER",
};

export function approverRoleForUser(user: User | null | undefined): ApproverRole | null {
  if (!user) return null;
  return EMAIL_TO_ROLE[user.email.toLowerCase()] ?? null;
}

// ─── Labels ────────────────────────────────────────────────────────────────

/** Static labels for known role ids. Dynamic roles (Organization page)
 *  resolve through roleDisplay's humanised fallback, or through the
 *  roles list where the caller has it. */
export const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: "Super Admin",
  ADMIN: "Admin",
  MANAGER: "Manager",
  VIEWER: "Viewer",
  SALES_ADMIN: "Sales Admin",
  CCM_ADMIN: "CCM Admin",
  FINANCE_LEAD: "Finance Lead",
  FINANCIAL_ADMIN: "Financial Admin",
  HR: "HR",
  ROSTER_ADMIN: "Roster Admin",
  INVENTORY_ADMIN: "Inventory Admin",
  TECH_ADMIN: "Tech Admin",
};

/** "PRIMARY_ADMIN" → "Primary Admin" when no label is known. */
export function roleDisplay(role: string | undefined | null): string {
  if (!role) return "";
  return (
    ROLE_LABEL[role] ??
    role
      .toLowerCase()
      .split("_")
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(" ")
  );
}
