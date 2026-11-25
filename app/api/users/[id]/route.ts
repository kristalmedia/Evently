import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getUserById, logAudit, upsertUser } from "@/lib/store";
import type { Department, Role } from "@/lib/types";
import type { InventoryDept } from "@/lib/inventory-types";
import { INVENTORY_DEPT_LABEL } from "@/lib/inventory-types";
import { getDepartmentByName } from "@/lib/org-store";

/**
 * PATCH — Super Admin only. Update a user's name and/or roles.
 * Spec §1B/§3: only Super Admins can edit names + roles. Change is audited.
 *
 * `secondaryRole` / `thirdRole` use null-vs-undefined semantics:
 *   undefined → don't touch (backwards compatible with older clients)
 *   null      → explicit clear
 *   Role      → set/overwrite
 *
 * `thirdRole` is additionally restricted to Super Admins by nature of this
 * whole route requiring "users.manage" (see `can()` in lib/permissions.ts —
 * no role holds that permission except via the Super Admin bypass), so
 * there's no separate gate to add here; the route-level check already is
 * the third-role gate. The corresponding UI control is only rendered for a
 * Super Admin viewer (see components/users/user-management-table.tsx).
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!can(session?.user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;
  const existing = getUserById(id);
  if (!existing) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    fullName?: string;
    role?: Role;
    department?: Department;
    secondaryRole?: Role | null;
    thirdRole?: Role | null;
    inventoryDept?: InventoryDept | null;
  };
  if (
    body.inventoryDept !== undefined &&
    body.inventoryDept !== null &&
    !(body.inventoryDept in INVENTORY_DEPT_LABEL)
  ) {
    return NextResponse.json(
      { error: `inventoryDept must be one of ${Object.keys(INVENTORY_DEPT_LABEL).join(", ")}` },
      { status: 400 },
    );
  }
  // Department (when supplied) must resolve to a row in the dynamic
  // org-store. Not validated against the TS Department union — IT can
  // add new departments via /organization and those are legitimate
  // values that haven't yet landed in the enum.
  if (body.department !== undefined) {
    const deptRec = getDepartmentByName(body.department);
    if (!deptRec) {
      return NextResponse.json(
        { error: `Unknown department "${body.department}". Add it under Organization → Departments first.` },
        { status: 400 },
      );
    }
  }

  // Reject secondary/third === primary, and third === secondary — makes no
  // sense and would silently become dead weight in every permission check.
  const nextPrimary = body.role ?? existing.role;
  const nextSecondaryRaw =
    body.secondaryRole === undefined ? existing.secondaryRole : body.secondaryRole ?? undefined;
  const nextThirdRaw =
    body.thirdRole === undefined ? existing.thirdRole : body.thirdRole ?? undefined;
  if (nextSecondaryRaw && nextSecondaryRaw === nextPrimary) {
    return NextResponse.json(
      { error: "Secondary role must differ from primary role." },
      { status: 400 }
    );
  }
  if (nextThirdRaw && (nextThirdRaw === nextPrimary || nextThirdRaw === nextSecondaryRaw)) {
    return NextResponse.json(
      { error: "Third role must differ from the primary and secondary roles." },
      { status: 400 }
    );
  }

  const nextInventoryDeptRaw =
    body.inventoryDept === undefined
      ? existing.inventoryDept
      : body.inventoryDept ?? undefined;

  const updated = {
    ...existing,
    ...(body.fullName ? { fullName: body.fullName } : {}),
    ...(body.role ? { role: body.role } : {}),
    ...(body.department ? { department: body.department } : {}),
    // Explicitly assign so an incoming null actually clears it (spread would
    // just set the key to null, which serializes fine but reads awkward
    // elsewhere; normalise to undefined here).
    secondaryRole: nextSecondaryRaw,
    thirdRole: nextThirdRaw,
    inventoryDept: nextInventoryDeptRaw,
  };
  upsertUser(updated);

  // Audit
  const changes: string[] = [];
  if (body.fullName && body.fullName !== existing.fullName) {
    changes.push(`name: "${existing.fullName}" → "${body.fullName}"`);
  }
  if (body.role && body.role !== existing.role) {
    changes.push(`role: ${existing.role} → ${body.role}`);
  }
  if (body.department && body.department !== existing.department) {
    changes.push(`department: ${existing.department} → ${body.department}`);
  }
  if (body.secondaryRole !== undefined && (body.secondaryRole ?? undefined) !== existing.secondaryRole) {
    changes.push(
      `secondaryRole: ${existing.secondaryRole ?? "—"} → ${body.secondaryRole ?? "—"}`
    );
  }
  if (body.thirdRole !== undefined && (body.thirdRole ?? undefined) !== existing.thirdRole) {
    changes.push(
      `thirdRole: ${existing.thirdRole ?? "—"} → ${body.thirdRole ?? "—"}`
    );
  }
  if (
    body.inventoryDept !== undefined &&
    (body.inventoryDept ?? undefined) !== existing.inventoryDept
  ) {
    const oldLabel = existing.inventoryDept ? INVENTORY_DEPT_LABEL[existing.inventoryDept] : "—";
    const newLabel = body.inventoryDept ? INVENTORY_DEPT_LABEL[body.inventoryDept] : "—";
    changes.push(`inventoryDept: ${oldLabel} → ${newLabel}`);
  }
  if (changes.length) {
    logAudit({
      kind: "USER_UPDATED",
      actor: session!.user,
      targetUserId: existing.id,
      details: `Target: ${existing.email}. ${changes.join("; ")}`,
    });
  }

  return NextResponse.json({ user: updated });
}
