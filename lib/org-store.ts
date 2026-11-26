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
 * Both lists are stored in PostgreSQL (tables `departments`, `roles`);
 * reads come from a per-process cache loaded at start-up (lib/db-init.ts)
 * and every write is awaited against Postgres before the cache changes.
 */

import { query } from "./db";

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

const g = globalThis as unknown as { __kristal_org_store?: OrgStore };

function org(): OrgStore {
  if (!g.__kristal_org_store) throw new Error("Evently database not loaded yet (organization).");
  return g.__kristal_org_store;
}

/** Load departments + roles from Postgres into the read cache. */
export async function loadOrgFromDb(): Promise<void> {
  const deps = await query<{ id: string; name: string; builtin: boolean; created_at: Date }>(
    "SELECT id, name, builtin, created_at FROM departments",
  );
  const rls = await query<{ id: string; name: string; label: string; builtin: boolean; created_at: Date }>(
    "SELECT id, name, label, builtin, created_at FROM roles",
  );
  g.__kristal_org_store = {
    departments: new Map(
      deps.map((d) => [d.id, { id: d.id, name: d.name, builtin: d.builtin, createdAt: new Date(d.created_at).toISOString() }]),
    ),
    roles: new Map(
      rls.map((r) => [r.id, { id: r.id, name: r.name, label: r.label, builtin: r.builtin, createdAt: new Date(r.created_at).toISOString() }]),
    ),
  };
}

/** Database-level invariants, run at start-up (lib/db-init.ts): seed the
 *  default departments on an empty table, make sure "Unassigned" and the
 *  four rule roles exist and are built-in. Other rows are left as IT set them. */
export async function ensureOrgInvariants(): Promise<void> {
  const [{ n }] = await query<{ n: string }>("SELECT count(*)::text AS n FROM departments");
  if (Number(n) === 0) {
    for (const name of SEED_DEPARTMENTS) {
      await query("INSERT INTO departments (id, name) VALUES ($1, $2)", [makeId("dept"), name]);
    }
  }
  await query(
    `INSERT INTO departments (id, name, builtin) SELECT $1, $2, TRUE
     WHERE NOT EXISTS (SELECT 1 FROM departments WHERE lower(name) = lower($2))`,
    [makeId("dept"), UNASSIGNED_DEPARTMENT],
  );
  await query("UPDATE departments SET builtin = (lower(name) = lower($1))", [UNASSIGNED_DEPARTMENT]);

  const base = Date.parse("2026-01-01T00:00:00.000Z");
  for (const [i, name] of RULE_ROLES.entries()) {
    await query(
      `INSERT INTO roles (id, name, label, builtin, created_at) VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (name) DO UPDATE SET builtin = TRUE, created_at = EXCLUDED.created_at`,
      [makeId("role"), name, RULE_ROLE_LABEL[name], new Date(base + i * 1000).toISOString()],
    );
  }
  await query("UPDATE roles SET builtin = FALSE WHERE NOT (name = ANY($1))", [RULE_ROLES as unknown as string[]]);
}

// ─── Department CRUD ──────────────────────────────────────────────────────

export function listDepartments(): DepartmentRecord[] {
  return Array.from(org().departments.values()).sort((a, b) =>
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
  return org().departments.get(id) ?? null;
}

export function getDepartmentByName(name: string): DepartmentRecord | null {
  const trimmed = name.trim().toLowerCase();
  for (const d of org().departments.values()) {
    if (d.name.toLowerCase() === trimmed) return d;
  }
  return null;
}

export async function addDepartment(name: string): Promise<DepartmentRecord> {
  const trimmed = name.trim();
  const id = makeId("dept");
  const rec: DepartmentRecord = { id, name: trimmed, createdAt: new Date().toISOString() };
  await query("INSERT INTO departments (id, name, created_at) VALUES ($1, $2, $3)", [id, trimmed, rec.createdAt]);
  org().departments.set(id, rec);
  return rec;
}

export async function updateDepartment(id: string, name: string): Promise<DepartmentRecord | null> {
  const existing = org().departments.get(id);
  if (!existing) return null;
  const next = { ...existing, name: name.trim() };
  await query("UPDATE departments SET name = $2 WHERE id = $1", [id, next.name]);
  org().departments.set(id, next);
  return next;
}

export async function deleteDepartment(id: string): Promise<boolean> {
  const existing = org().departments.get(id);
  if (!existing) return false;
  if (existing.builtin) return false;
  await query("DELETE FROM departments WHERE id = $1", [id]);
  return org().departments.delete(id);
}

// ─── Role CRUD ────────────────────────────────────────────────────────────

export function listRoles(): RoleRecord[] {
  return Array.from(org().roles.values()).sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}

export function getRoleById(id: string): RoleRecord | null {
  return org().roles.get(id) ?? null;
}

export function getRoleByName(name: string): RoleRecord | null {
  const trimmed = name.trim().toLowerCase();
  for (const r of org().roles.values()) {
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

export async function addRole(input: { name: string; label?: string }): Promise<RoleRecord> {
  const name = input.name.trim();
  const label = input.label?.trim() || name;
  const id = makeId("role");
  const rec: RoleRecord = { id, name, label, createdAt: new Date().toISOString() };
  await query("INSERT INTO roles (id, name, label, created_at) VALUES ($1, $2, $3, $4)", [id, name, label, rec.createdAt]);
  org().roles.set(id, rec);
  return rec;
}

export async function updateRole(
  id: string,
  patch: { name?: string; label?: string },
): Promise<RoleRecord | null> {
  const existing = org().roles.get(id);
  if (!existing) return null;
  const next: RoleRecord = {
    ...existing,
    label: patch.label?.trim() || existing.label,
    name: existing.builtin ? existing.name : patch.name?.trim() || existing.name,
  };
  await query("UPDATE roles SET name = $2, label = $3 WHERE id = $1", [id, next.name, next.label]);
  org().roles.set(id, next);
  return next;
}

export async function deleteRole(id: string): Promise<boolean> {
  const existing = org().roles.get(id);
  if (!existing) return false;
  if (existing.builtin) return false;
  await query("DELETE FROM roles WHERE id = $1", [id]);
  return org().roles.delete(id);
}

/** Display label for a role id as stored on User.role. */
export function roleLabel(name: string): string {
  return getRoleByName(name)?.label ?? name;
}
