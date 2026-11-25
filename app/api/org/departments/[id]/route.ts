import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  deleteDepartment,
  getDepartmentById,
  getDepartmentByName,
  updateDepartment,
} from "@/lib/org-store";
import { getAllUsers, logAudit } from "@/lib/store";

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
  const updated = updateDepartment(id, name);
  logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: renamed department "${existing.name}" → "${name}"`,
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
  const inUse = getAllUsers().filter(
    (u) => u.department === existing.name,
  ).length;
  const ok = deleteDepartment(id);
  if (!ok) {
    return NextResponse.json({ error: "Delete failed." }, { status: 500 });
  }
  logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: deleted department "${existing.name}" (was held by ${inUse} user${inUse === 1 ? "" : "s"})`,
  });
  return NextResponse.json({ ok: true, usersAffected: inUse });
}
