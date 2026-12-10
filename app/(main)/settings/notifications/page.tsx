import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getNotificationRules } from "@/lib/notification-settings";
import { transportStatus } from "@/lib/store";
import { NotificationRulesTable } from "@/components/settings/notification-rules-table";

/** Settings → Notifications: who gets each alert, and email on/off. */
export default async function NotificationSettingsPage() {
  const { user } = await requireSession();
  if (!can(user, "system.settings")) redirect("/dashboard");

  return (
    <NotificationRulesTable
      initialRules={getNotificationRules()}
      emailLive={transportStatus().configured}
    />
  );
}
