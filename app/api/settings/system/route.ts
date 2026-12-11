import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { saveSystemSettings } from "@/lib/system-settings";
import { logAudit } from "@/lib/store";

/** Settings → System settings. Super Admins (system.settings) only. */
export async function PUT(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(session.user, "system.settings")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { settings?: unknown } | null;
  if (!body?.settings) return NextResponse.json({ error: "Missing settings." }, { status: 400 });
  const settings = await saveSystemSettings(body.settings);
  await logAudit({
    kind: "SETTINGS_CHANGED",
    actor: session.user,
    details: `System settings updated — Magnet check every ${settings.magnetPollMinutes} min`,
  });
  return NextResponse.json({ ok: true, settings });
}
