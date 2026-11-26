import { requireSession } from "@/lib/auth";
import { getNotifications, markAllNotificationsRead } from "@/lib/store";
import { PageHeader } from "@/components/shared/page-header";
import { NotificationsView } from "@/components/notifications/notifications-view";

export default async function NotificationsPage() {
  const { user } = await requireSession();
  const list = getNotifications(user.id);
  // Opening the page counts as reading them (the list above still shows
  // which ones were new).
  await markAllNotificationsRead(user.id);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Alerts"
        title="Notifications"
        description="Approval requests, decisions and items to resolve on your events. Open the event to act on them."
      />
      <NotificationsView notifications={list} />
    </div>
  );
}
