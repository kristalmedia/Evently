import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { addRole, getRoleByName, listRoles } from "@/lib/org-store";
import { logAudit } from "@/lib/store";

export async function GET() {
  const session = await getSession();
  if (!can(session?.user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json({ roles: listRoles() });
}

export async function POST(req: Request) {
  const session = await getSession();
  const user = session?.user;
  if (!can(user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    name?: unknown;
    label?: unknown;
  };
  const rawName = typeof body.name === "string" ? body.name.trim() : "";
  const rawLabel = typeof body.label === "string" ? body.label.trim() : "";
  if (rawName.length < 2 || rawName.length > 40) {
    return NextResponse.json(
      { error: "Role name must be 2–40 characters." },
      { status: 400 },
    );
  }
  // Name is the stable identifier the permission system reads from
  // user.role, so block whitespace / mixed case to avoid two near-identical
  // entries ("Supervisor" and "supervisor") that drift silently.
  if (!/^[A-Z][A-Z0-9_]*$/.test(rawName)) {
    return NextResponse.json(
      {
        error:
          "Role name must be UPPER_SNAKE_CASE (e.g. SUPERVISOR). Use the Label field for the pretty name shown in dropdowns.",
      },
      { status: 400 },
    );
  }
  if (getRoleByName(rawName)) {
    return NextResponse.json(
      { error: `A role named "${rawName}" already exists.` },
      { status: 409 },
    );
  }
  const role = addRole({ name: rawName, label: rawLabel || undefined });
  logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: added role "${role.name}" (${role.label})`,
  });
  return NextResponse.json({ role }, { status: 201 });
}
