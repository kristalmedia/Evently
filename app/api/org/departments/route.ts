import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import {
  addDepartment,
  getDepartmentByName,
  listDepartments,
} from "@/lib/org-store";
import { logAudit } from "@/lib/store";

/**
 * Departments catalogue — IT-admin editable. See lib/org-store.ts for the
 * seed + store, and app/(main)/organization/page.tsx for the UI.
 *
 * All routes are Super-Admin gated via the "users.manage" permission
 * (nobody holds that grant without Super Admin on them).
 */
export async function GET() {
  const session = await getSession();
  if (!can(session?.user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json({ departments: listDepartments() });
}

export async function POST(req: Request) {
  const session = await getSession();
  const user = session?.user;
  if (!can(user, "users.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { name?: unknown };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 60) {
    return NextResponse.json(
      { error: "Department name must be 2–60 characters." },
      { status: 400 },
    );
  }
  if (getDepartmentByName(name)) {
    return NextResponse.json(
      { error: `A department named "${name}" already exists.` },
      { status: 409 },
    );
  }
  const dept = await addDepartment(name);
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user!,
    details: `Organization: added department "${dept.name}"`,
  });
  return NextResponse.json({ department: dept }, { status: 201 });
}
