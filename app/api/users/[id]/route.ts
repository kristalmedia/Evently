import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getUserById, logAudit, upsertUser } from "@/lib/store";
import type { Role, User } from "@/lib/types";
import { getDepartmentByName, getRoleByName } from "@/lib/org-store";

/**
 * PATCH — Super Admin only (users.manage). Update a user's name, role and
 * department. Single-role model: any legacy secondaryRole / thirdRole /
 * inventoryDept left on the record is cleared on every save (inventory
 * access now follows User.department). Change is audited.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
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
    role?: string;
    department?: string;
  };

  let department = existing.department;
  if (body.department !== undefined) {
    const deptRec = getDepartmentByName(body.department);
    if (!deptRec) {
      return NextResponse.json(
        { error: `Unknown department "${body.department}". Add it under Organization → Departments first.` },
        { status: 400 },
      );
    }
    department = deptRec.name;
  }

  let role = existing.role;
  if (body.role !== undefined) {
    const roleRec = getRoleByName(body.role);
    if (!roleRec) {
      return NextResponse.json(
        { error: `Unknown role "${body.role}". Add it under Organization → Roles first.` },
        { status: 400 },
      );
    }
    role = roleRec.name as Role;
  }

  const updated: User = {
    ...existing,
    ...(body.fullName ? { fullName: body.fullName } : {}),
    role,
    department,
    secondaryRole: undefined,
    thirdRole: undefined,
    inventoryDept: undefined,
  };
  await upsertUser(updated);

  const changes: string[] = [];
  if (body.fullName && body.fullName !== existing.fullName) {
    changes.push(`name: "${existing.fullName}" → "${body.fullName}"`);
  }
  if (role !== existing.role) changes.push(`role: ${existing.role} → ${role}`);
  if (department !== existing.department) {
    changes.push(`department: ${existing.department} → ${department}`);
  }
  if (changes.length) {
    await logAudit({
      kind: "USER_UPDATED",
      actor: session!.user,
      targetUserId: existing.id,
      details: `Target: ${existing.email}. ${changes.join("; ")}`,
    });
  }

  return NextResponse.json({ user: updated });
}
