import type { Role } from "./types";

/**
 * Dynamic Department + Role registry.
 *
 * Previously Evently kept the Department and Role lists as hard-coded TS
 * string unions. That made the "I just want to clean up the role list"
 * workflow a code deploy. This store lifts both into runtime records that
 * IT Admins can edit from the Organization page.
 *
 * The TypeScript Role / Department unions in lib/types.ts still exist —
 * the permission matrix (ROLE_PERMISSIONS in lib/permissions.ts) is still
 * keyed by those names, so a role added here has no permissions attached
 * until the rules system lands. That's intentional per Zaki's plan to
 * "set rules based on assigned role and department" in a later phase.
 *
 * Both stores are globalThis-anchored for HMR survival and seeded on first
 * read from the current TS enums so a fresh process boots with the same
 * list the type-level code already names.
 */

import { INVENTORY_DEPT_LABEL } from "./inventory-types";

const CURRENT_DEPARTMENTS = [
  "Sales",
  "Finance",
  "Technical",
  "IT",
  "CCM",
  "HR",
  "General Manager",
  "Unassigned",
] as const;

/** The TS union has every known role at build time; the seed order below
 *  matches the order these appear across the app (Super Admin at the top,
 *  Viewer at the bottom). Any role added later via the UI goes to the end
 *  of the list in createdAt order. */
const CURRENT_ROLES: readonly Role[] = [
  "SUPER_ADMIN",
  "SALES_ADMIN",
  "CCM_ADMIN",
  "MANAGER",
  "FINANCE_LEAD",
  "FINANCIAL_ADMIN",
  "TECH_ADMIN",
  "ROSTER_ADMIN",
  "INVENTORY_ADMIN",
  "HR",
  "VIEWER",
];

/** Display label for a seeded role. Dynamic roles use their raw name. */
const SEEDED_ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: "Super Admin",
  SALES_ADMIN: "Sales Admin",
  CCM_ADMIN: "CCM Admin",
  MANAGER: "Manager",
  FINANCE_LEAD: "Finance Lead",
  FINANCIAL_ADMIN: "Financial Admin",
  TECH_ADMIN: "Tech Admin",
  ROSTER_ADMIN: "Roster Admin",
  INVENTORY_ADMIN: "Inventory Admin",
  HR: "HR",
  VIEWER: "Viewer",
};

export interface DepartmentRecord {
  id: string;
  name: string;
  createdAt: string;
  /** Prevents deletion of the Unassigned catch-all so Entra auto-provisioned
   *  accounts always have a landing department. Everything else is
   *  freely deletable. */
  builtin?: boolean;
}

export interface RoleRecord {
  id: string;
  /** Stable name that user.role is compared against. For seeded roles this
   *  is the uppercase enum value (SUPER_ADMIN); dynamic roles use whatever
   *  string IT typed in. */
  name: string;
  /** Pretty label shown in dropdowns. Defaults to the SEEDED_ROLE_LABEL
   *  entry for seeded roles, or the name verbatim for dynamic ones. */
  label: string;
  createdAt: string;
  /** SUPER_ADMIN only — can't be deleted or renamed through the UI. The
   *  permission system hangs off the SUPER_ADMIN string specifically
   *  (see isSuperAdmin in lib/permissions.ts), so losing it would brick
   *  every god-mode capability in the app. */
  builtin?: boolean;
}

interface OrgStore {
  departments: Map<string, DepartmentRecord>;
  roles: Map<string, RoleRecord>;
}

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function seedStore(): OrgStore {
  const now = new Date().toISOString();
  const departments = new Map<string, DepartmentRecord>();
  for (const name of CURRENT_DEPARTMENTS) {
    const id = makeId("dept");
    departments.set(id, {
      id,
      name,
      createdAt: now,
      builtin: name === "Unassigned",
    });
  }
  const roles = new Map<string, RoleRecord>();
  for (const name of CURRENT_ROLES) {
    const id = makeId("role");
    roles.set(id, {
      id,
      name,
      label: SEEDED_ROLE_LABEL[name] ?? name,
      createdAt: now,
      builtin: name === "SUPER_ADMIN",
    });
  }
  return { departments, roles };
}

const g = globalThis as unknown as { __kristal_org_store?: OrgStore };
const orgStore: OrgStore = g.__kristal_org_store ?? (g.__kristal_org_store = seedStore());

// ─── Department CRUD ──────────────────────────────────────────────────────

export function listDepartments(): DepartmentRecord[] {
  return Array.from(orgStore.departments.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

export function getDepartmentById(id: string): DepartmentRecord | null {
  return orgStore.departments.get(id) ?? null;
}

export function getDepartmentByName(name: string): DepartmentRecord | null {
  const trimmed = name.trim().toLowerCase();
  for (const d of orgStore.departments.values()) {
    if (d.name.toLowerCase() === trimmed) return d;
  }
  return null;
}

export function addDepartment(name: string): DepartmentRecord {
  const trimmed = name.trim();
  const id = makeId("dept");
  const rec: DepartmentRecord = { id, name: trimmed, createdAt: new Date().toISOString() };
  orgStore.departments.set(id, rec);
  return rec;
}

export function updateDepartment(id: string, name: string): DepartmentRecord | null {
  const existing = orgStore.departments.get(id);
  if (!existing) return null;
  const next = { ...existing, name: name.trim() };
  orgStore.departments.set(id, next);
  return next;
}

export function deleteDepartment(id: string): boolean {
  const existing = orgStore.departments.get(id);
  if (!existing) return false;
  if (existing.builtin) return false;
  return orgStore.departments.delete(id);
}

// ─── Role CRUD ────────────────────────────────────────────────────────────

export function listRoles(): RoleRecord[] {
  // Seeded order (createdAt asc): preserves the "Super Admin first,
  // Viewer last" grouping on fresh install. User-added roles append.
  return Array.from(orgStore.roles.values()).sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}

export function getRoleById(id: string): RoleRecord | null {
  return orgStore.roles.get(id) ?? null;
}

export function getRoleByName(name: string): RoleRecord | null {
  const trimmed = name.trim().toLowerCase();
  for (const r of orgStore.roles.values()) {
    if (r.name.toLowerCase() === trimmed) return r;
  }
  return null;
}

/** Derive a stable UPPER_SNAKE_CASE identifier from a human-typed role
 *  name. This is what gets persisted on User.role and read by
 *  lib/permissions.ts's string-keyed matrix, so it must be deterministic
 *  AND contain only [A-Z0-9_] with no leading digit.
 *
 *  Examples (from Zaki's spec):
 *    "Admin"            → "ADMIN"
 *    "Primary Admin"    → "PRIMARY_ADMIN"
 *    "Secondary Admin"  → "SECONDARY_ADMIN"
 *    "  Primary-Admin " → "PRIMARY_ADMIN"
 *    "QA/UAT Tester"    → "QA_UAT_TESTER"
 *
 *  A leading digit is prefixed with underscore ("3rd Line" → "_3RD_LINE")
 *  so the result always satisfies the role-name regex. An input that
 *  slugifies to empty (all punctuation) returns "" — the caller treats
 *  that as a validation error. */
export function slugifyRoleName(input: string): string {
  const base = input
    .trim()
    .toUpperCase()
    // Any run of non-alphanumeric → single underscore.
    .replace(/[^A-Z0-9]+/g, "_")
    // Trim leading/trailing underscores so "  Admin  " doesn't become "_ADMIN_".
    .replace(/^_+|_+$/g, "");
  if (!base) return "";
  // Regex requires a leading letter — prefix underscore for pure-digit starts.
  return /^[0-9]/.test(base) ? `_${base}` : base;
}

export function addRole(input: { name: string; label?: string }): RoleRecord {
  const name = input.name.trim();
  const label = input.label?.trim() || name;
  const id = makeId("role");
  const rec: RoleRecord = { id, name, label, createdAt: new Date().toISOString() };
  orgStore.roles.set(id, rec);
  return rec;
}

export function updateRole(
  id: string,
  patch: { name?: string; label?: string },
): RoleRecord | null {
  const existing = orgStore.roles.get(id);
  if (!existing) return null;
  // Builtin: label may be edited but the stable name is frozen so
  // lib/permissions.ts's string comparisons keep working.
  const next: RoleRecord = {
    ...existing,
    label: patch.label?.trim() || existing.label,
    name: existing.builtin
      ? existing.name
      : (patch.name?.trim() || existing.name),
  };
  orgStore.roles.set(id, next);
  return next;
}

export function deleteRole(id: string): boolean {
  const existing = orgStore.roles.get(id);
  if (!existing) return false;
  if (existing.builtin) return false;
  return orgStore.roles.delete(id);
}

/** Convenience: display label for a role name (as stored on User.role).
 *  Falls back to the raw name for unknown values so an orphaned
 *  assignment still renders something readable. Used by the Users table
 *  and the role picker's display row. */
export function roleLabel(name: string): string {
  const rec = getRoleByName(name);
  if (rec) return rec.label;
  return name;
}

/** Re-exposed for the Users page so Zaki doesn't accidentally import
 *  INVENTORY_DEPT_LABEL from two different files. No dynamic behaviour
 *  yet — the inventory-dept list is still hardcoded in lib/inventory-types.ts
 *  (it's a different concept than the per-user Department enum this
 *  module tracks). */
export { INVENTORY_DEPT_LABEL };
