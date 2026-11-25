import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  deleteRole,
  getRoleById,
  getRoleByName,
  updateRole,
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
  const existing = getRoleById(id);
  if (!existing) {
    return NextResponse.json({ error: "Role not found." }, { status: 404 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    name?: unknown;
    label?: unknown;
  };
  const rawName = typeof body.name === "string" ? body.name.trim() : undefined;
  const rawLabel = typeof body.label === "string" ? body.label.trim() : undefined;

  // Built-in roles: label can be edited (cosmetic), but the stable name is
  // frozen — lib/permissions.ts keys ROLE_PERMISSIONS on the exact string.
  if (rawName !== undefined && existing.builtin && rawName !== existing.name) {
    return NextResponse.json(
      {
        error: `"${existing.name}" is a built-in role; its stable name can't be changed. You can rename the label (dropdown display) only.`,
      },
      { status: 400 },
    );
  }
  if (rawName !== undefined && !existing.builtin) {
    if (rawName.length < 2 || rawName.length > 40) {
      return NextResponse.json(
        { error: "Role name must be 2–40 characters." },
        { status: 400 },
      );
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(rawName)) {
      return NextResponse.json(
        { error: "Role name must be UPPER_SNAKE_CASE (e.g. SUPERVISOR)." },
        { status: 400 },
      );
    }
    const clash = getRoleByName(rawName);
    if (clash && clash.id !== id) {
      return NextResponse.json(
        { error: `A role named "${rawName}" already exists.` },
        { status: 409 },
      );
    }
  }
  if (rawLabel !== undefined && (rawLabel.length < 1 || rawLabel.length > 60)) {
    return NextResponse.json(
      { error: "Role label must be 1–60 characters." },
      { status: 400 },
    );
  }
  const updated = updateRole(id, { name: rawName, label: rawLabel });
  logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: updated role "${existing.name}" → name="${updated?.name}", label="${updated?.label}"`,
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
        error: `"${existing.name}" is built-in and can't be deleted — losing it would strip god-mode from every Super Admin.`,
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
  const ok = deleteRole(id);
  if (!ok) {
    return NextResponse.json({ error: "Delete failed." }, { status: 500 });
  }
  logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: deleted role "${existing.name}" (was held by ${inUse} user${inUse === 1 ? "" : "s"})`,
  });
  return NextResponse.json({ ok: true, usersAffected: inUse });
}
