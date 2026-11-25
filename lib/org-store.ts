/**
 * Dynamic Department + Role registry (Organization page).
 *
 * Departments are fully dynamic: every registered department gets its own
 * Inventory section and its own roster card on each event, keyed by the
 * department NAME. Renames cascade (see app/api/org/departments/[id]).
 *
 * Roles: the permission rules (lib/permissions.ts) are defined for exactly
 * four stable role ids — SUPER_ADMIN, ADMIN, MANAGER, VIEWER. Those four
 * are built-in (can't be deleted; label can be renamed). Any other role
 * IT adds here is a label only and is treated as VIEWER by the rules
 * until rules for it exist.
 *
 * Both lists are globalThis-anchored for HMR survival and persisted to
 * `.data/org.json` so edits survive restarts.
 */

import { loadSnapshot, registerSnapshot } from "./persist";

const SEED_DEPARTMENTS = [
  "Sales",
  "Finance",
  "Technical",
  "IT",
  "CCM",
  "HR",
  "General Manager",
  "Unassigned",
] as const;

/** The catch-all department. Built-in; receives users and inventory from
 *  deleted departments. */
export const UNASSIGNED_DEPARTMENT = "Unassigned";

/** Stable ids the permission rules are written against. */
export const RULE_ROLES = ["SUPER_ADMIN", "ADMIN", "MANAGER", "VIEWER"] as const;
export type RuleRole = (typeof RULE_ROLES)[number];

const RULE_ROLE_LABEL: Record<RuleRole, string> = {
  SUPER_ADMIN: "Super Admin",
  ADMIN: "Admin",
  MANAGER: "Manager",
  VIEWER: "Viewer",
};

export interface DepartmentRecord {
  id: string;
  name: string;
  createdAt: string;
  /** "Unassigned" only — can't be renamed or deleted. */
  builtin?: boolean;
}

export interface RoleRecord {
  id: string;
  /** Stable UPPER_SNAKE_CASE id stored on User.role. */
  name: string;
  /** Display label ("Role Name" on the Organization page). */
  label: string;
  createdAt: string;
  /** The four rule roles — can't be deleted (label may be renamed). */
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
  const snap = loadSnapshot<{ departments?: DepartmentRecord[]; roles?: RoleRecord[] }>("org");
  const departments = new Map<string, DepartmentRecord>();
  const roles = new Map<string, RoleRecord>();
  if (snap?.departments?.length) {
    for (const d of snap.departments) departments.set(d.id, d);
  } else {
    const now = new Date().toISOString();
    for (const name of SEED_DEPARTMENTS) {
      const id = makeId("dept");
      departments.set(id, { id, name, createdAt: now });
    }
  }
  if (snap?.roles?.length) {
    for (const r of snap.roles) roles.set(r.id, r);
  }
  return { departments, roles };
}

/** Invariants enforced on every load (incl. a live store left over from an
 *  older build): Unassigned exists and is builtin; the four rule roles exist
 *  and are builtin. Other departments/roles are left exactly as IT set them. */
function ensureInvariants(s: OrgStore): void {
  let unassigned = Array.from(s.departments.values()).find(
    (d) => d.name.toLowerCase() === UNASSIGNED_DEPARTMENT.toLowerCase(),
  );
  if (!unassigned) {
    const id = makeId("dept");
    unassigned = { id, name: UNASSIGNED_DEPARTMENT, createdAt: new Date().toISOString() };
  }
  s.departments.set(unassigned.id, { ...unassigned, builtin: true });
  for (const d of s.departments.values()) {
    if (d.id !== unassigned.id && d.builtin) s.departments.set(d.id, { ...d, builtin: false });
  }

  // Seed-order timestamps so the rule roles list first, in rule order.
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  RULE_ROLES.forEach((name, i) => {
    const existing = Array.from(s.roles.values()).find((r) => r.name === name);
    const createdAt = new Date(base + i * 1000).toISOString();
    if (existing) {
      s.roles.set(existing.id, { ...existing, builtin: true, createdAt });
    } else {
      const id = makeId("role");
      s.roles.set(id, { id, name, label: RULE_ROLE_LABEL[name], createdAt, builtin: true });
    }
  });
  for (const r of s.roles.values()) {
    if (!(RULE_ROLES as readonly string[]).includes(r.name) && r.builtin) {
      s.roles.set(r.id, { ...r, builtin: false });
    }
  }
}

const g = globalThis as unknown as { __kristal_org_store?: OrgStore };
const orgStore: OrgStore = g.__kristal_org_store ?? (g.__kristal_org_store = seedStore());
ensureInvariants(orgStore);

registerSnapshot("org", () => {
  const s = g.__kristal_org_store ?? orgStore;
  return {
    departments: Array.from(s.departments.values()),
    roles: Array.from(s.roles.values()),
  };
});

// ─── Department CRUD ──────────────────────────────────────────────────────

export function listDepartments(): DepartmentRecord[] {
  return Array.from(orgStore.departments.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

/** Department names in display order: alphabetical, Unassigned last. Used
 *  for Inventory sections and event roster cards. */
export function orderedDepartmentNames(): string[] {
  const names = listDepartments().map((d) => d.name);
  const rest = names.filter((n) => n !== UNASSIGNED_DEPARTMENT);
  return names.includes(UNASSIGNED_DEPARTMENT) ? [...rest, UNASSIGNED_DEPARTMENT] : rest;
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
 *  name: "Primary Admin" → "PRIMARY_ADMIN", "3rd Line" → "_3RD_LINE".
 *  Returns "" for input with no letters/digits (caller rejects). */
export function slugifyRoleName(input: string): string {
  const base = input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!base) return "";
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
  const next: RoleRecord = {
    ...existing,
    label: patch.label?.trim() || existing.label,
    name: existing.builtin ? existing.name : patch.name?.trim() || existing.name,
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

/** Display label for a role id as stored on User.role. */
export function roleLabel(name: string): string {
  return getRoleByName(name)?.label ?? name;
}
