import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  addRole,
  getRoleByName,
  listRoles,
  slugifyRoleName,
} from "@/lib/org-store";
import { logAudit } from "@/lib/store";

export async function GET() {
  const session = await getSession();
  if (!can(session?.user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json({ roles: listRoles() });
}

/**
 * POST — register a new role. The client sends a single `label` field
 * (what the user typed as "Role Name" on the form); the stable UPPER_
 * SNAKE_CASE identifier that gets persisted on User.role is derived
 * from it server-side via slugifyRoleName. If two labels slugify to
 * the same stable name (e.g. "Primary-Admin" and "Primary Admin"),
 * the second POST is rejected as a duplicate.
 *
 * The response includes both fields so the UI can render the derived
 * stable name anywhere it wants to, but the create form doesn't
 * surface it.
 */
export async function POST(req: Request) {
  const session = await getSession();
  const user = session?.user;
  if (!can(user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { label?: unknown };
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (label.length < 2 || label.length > 60) {
    return NextResponse.json(
      { error: "Role name must be 2–60 characters." },
      { status: 400 },
    );
  }
  const stable = slugifyRoleName(label);
  if (!stable) {
    return NextResponse.json(
      {
        error:
          "Role name must contain at least one letter or digit (punctuation alone isn't enough to derive a stable id).",
      },
      { status: 400 },
    );
  }
  if (getRoleByName(stable)) {
    return NextResponse.json(
      {
        error: `A role already exists with the stable id "${stable}" (derived from "${label}"). Pick a different name.`,
      },
      { status: 409 },
    );
  }
  const role = await addRole({ name: stable, label });
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: added role "${role.label}" (stable: ${role.name})`,
  });
  return NextResponse.json({ role }, { status: 201 });
}
