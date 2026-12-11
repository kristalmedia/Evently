import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getSystemSettings } from "@/lib/system-settings";
import { SystemSettingsForm } from "@/components/settings/system-settings-form";

/** Settings → System settings. */
export default async function SystemSettingsPage() {
  const { user } = await requireSession();
  if (!can(user, "system.settings")) redirect("/dashboard");
  return <SystemSettingsForm initial={getSystemSettings()} />;
}
