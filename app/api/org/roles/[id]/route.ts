import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  deleteRole,
  getRoleById,
  updateRole,
} from "@/lib/org-store";
import { getAllUsers, logAudit } from "@/lib/store";

/**
 * PATCH — rename an existing role. The client sends only `label` (the
 * human-typed "Role Name"); the stable UPPER_SNAKE_CASE id — which is
 * what every assigned User.role string already points at — is
 * DELIBERATELY immutable through this surface. Changing the stable id
 * on rename would orphan every user currently holding that role.
 *
 * For a builtin role the label can be edited too; that's purely
 * cosmetic and doesn't affect lib/permissions.ts's grants.
 */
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
  const existing = getRoleById(id);
  if (!existing) {
    return NextResponse.json({ error: "Role not found." }, { status: 404 });
  }
  const body = (await req.json().catch(() => ({}))) as { label?: unknown };
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (label.length < 2 || label.length > 60) {
    return NextResponse.json(
      { error: "Role name must be 2–60 characters." },
      { status: 400 },
    );
  }
  const updated = await updateRole(id, { label });
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: renamed role (stable: ${existing.name}) "${existing.label}" → "${label}"`,
  });
  return NextResponse.json({ role: updated });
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
  const existing = getRoleById(id);
  if (!existing) {
    return NextResponse.json({ error: "Role not found." }, { status: 404 });
  }
  if (existing.builtin) {
    return NextResponse.json(
      {
        error: `"${existing.label}" is built-in and can't be deleted — Evently's access rules are written against it.`,
      },
      { status: 400 },
    );
  }
  // Report how many users carry the role so the UI's confirm dialog can
  // quote the number back before IT commits to the delete.
  const inUse = getAllUsers().filter(
    (u) =>
      u.role === existing.name ||
      u.secondaryRole === existing.name ||
      u.thirdRole === existing.name,
  ).length;
  const ok = await deleteRole(id);
  if (!ok) {
    return NextResponse.json({ error: "Delete failed." }, { status: 500 });
  }
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: deleted role "${existing.label}" (stable: ${existing.name}; was held by ${inUse} user${inUse === 1 ? "" : "s"})`,
  });
  return NextResponse.json({ ok: true, usersAffected: inUse });
}
