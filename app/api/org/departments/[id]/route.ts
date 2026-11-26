import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  deleteDepartment,
  getDepartmentById,
  getDepartmentByName,
  updateDepartment,
} from "@/lib/org-store";
import { getAllUsers, logAudit, upsertUser } from "@/lib/store";
import { reassignCatalogDepartment, renameInventoryDeptSetting } from "@/lib/inventory-store";
import { renameRosterDepartment } from "@/lib/shadow-events";
import { UNASSIGNED_DEPARTMENT } from "@/lib/org-store";

/** Move every user in department `from` to `to`. Returns the count. */
async function moveUsers(from: string, to: string): Promise<number> {
  let n = 0;
  for (const u of getAllUsers()) {
    if (u.department !== from) continue;
    await upsertUser({ ...u, department: to });
    n += 1;
  }
  return n;
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!can(user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;
  const existing = getDepartmentById(id);
  if (!existing) {
    return NextResponse.json({ error: "Department not found." }, { status: 404 });
  }
  if (existing.builtin) {
    return NextResponse.json(
      { error: `"${existing.name}" is a built-in department and can't be renamed.` },
      { status: 400 },
    );
  }
  const body = (await req.json().catch(() => ({}))) as { name?: unknown };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 60) {
    return NextResponse.json(
      { error: "Department name must be 2–60 characters." },
      { status: 400 },
    );
  }
  const clash = getDepartmentByName(name);
  if (clash && clash.id !== id) {
    return NextResponse.json(
      { error: `A department named "${name}" already exists.` },
      { status: 409 },
    );
  }
  const updated = await updateDepartment(id, name);
  // Cascade: users, inventory ownership and roster cards are all keyed
  // by department NAME, so they follow the rename.
  const usersMoved = await moveUsers(existing.name, name);
  const assetsMoved = await reassignCatalogDepartment(existing.name, name);
  await renameRosterDepartment(existing.name, name);
  await renameInventoryDeptSetting(existing.name, name);
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: renamed department "${existing.name}" → "${name}" (${usersMoved} users, ${assetsMoved} assets carried over)`,
  });
  return NextResponse.json({ department: updated });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!can(user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;
  const existing = getDepartmentById(id);
  if (!existing) {
    return NextResponse.json({ error: "Department not found." }, { status: 404 });
  }
  if (existing.builtin) {
    return NextResponse.json(
      { error: `"${existing.name}" is a built-in department and can't be deleted.` },
      { status: 400 },
    );
  }
  // Count how many users still carry this department as a courtesy heads-up.
  // Delete goes through either way — the UI's confirm dialog quotes this
  // number back so IT doesn't nuke a dept out from under 20 live users by
  // accident.
  const ok = await deleteDepartment(id);
  if (!ok) {
    return NextResponse.json({ error: "Delete failed." }, { status: 500 });
  }
  // Users and assets of a deleted department fall back to Unassigned.
  const inUse = await moveUsers(existing.name, UNASSIGNED_DEPARTMENT);
  const assetsMoved = await reassignCatalogDepartment(existing.name, UNASSIGNED_DEPARTMENT);
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: deleted department "${existing.name}" (${inUse} user${inUse === 1 ? "" : "s"} and ${assetsMoved} asset${assetsMoved === 1 ? "" : "s"} moved to Unassigned)`,
  });
  return NextResponse.json({ ok: true, usersAffected: inUse });
}
