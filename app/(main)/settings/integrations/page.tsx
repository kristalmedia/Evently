import { redirect } from "next/navigation";
import { Cog } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";

/** Settings → Integrations (placeholder until more are wired up). */
export default async function IntegrationsSettingsPage() {
  const { user } = await requireSession();
  if (!can(user, "system.settings")) redirect("/dashboard");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Cog className="h-4 w-4 text-muted-foreground" />
          Other integrations
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">
          Microsoft Entra ID single sign-on, company profile, timezone, and
          calendar preferences will land here as they&apos;re wired up.
        </p>
      </CardContent>
    </Card>
  );
}
