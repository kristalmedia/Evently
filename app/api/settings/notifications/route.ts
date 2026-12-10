import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getNotificationRules, saveNotificationRules } from "@/lib/notification-settings";
import { logAudit } from "@/lib/store";

/** Settings → Notifications rules. Super Admins (system.settings) only. */
async function gate() {
  const session = await getSession();
  if (!session) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (!can(session.user, "system.settings")) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { user: session.user };
}

export async function GET() {
  const g = await gate();
  if (g.error) return g.error;
  return NextResponse.json({ rules: getNotificationRules() });
}

export async function PUT(req: Request) {
  const g = await gate();
  if (g.error) return g.error;
  const body = (await req.json().catch(() => null)) as { rules?: unknown } | null;
  if (!body?.rules) return NextResponse.json({ error: "Missing rules." }, { status: 400 });
  const rules = await saveNotificationRules(body.rules);
  await logAudit({ kind: "SETTINGS_CHANGED", actor: g.user, details: "Notification settings updated" });
  return NextResponse.json({ ok: true, rules });
}
