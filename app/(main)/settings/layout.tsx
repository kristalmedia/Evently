import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { SettingsNav } from "@/components/settings/settings-nav";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";

/** Settings shell: page header + submenu, each submenu its own route. */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requireSession();
  if (!can(user, "system.settings")) redirect("/dashboard");

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="System administration"
        title="Settings"
        description="Notifications, email delivery, sign-in and integrations."
      />
      <div className="grid gap-6 md:grid-cols-[200px_1fr]">
        <SettingsNav />
        <div className="min-w-0 space-y-6">{children}</div>
      </div>
    </div>
  );
}
