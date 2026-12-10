import { redirect } from "next/navigation";
import { CheckCircle2, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { sessionDbPath, sessionDurationDays } from "@/lib/better-auth";

/** Settings → Sign-in & sessions. */
export default async function SignInSettingsPage() {
  const { user } = await requireSession();
  if (!can(user, "system.settings")) redirect("/dashboard");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Clock className="h-4 w-4 text-accent" />
          Sign-in session
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border p-4 flex items-start gap-3">
          <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0 flex-1">
            <div className="text-sm font-medium">
              Sessions last {sessionDurationDays} day
              {sessionDurationDays === 1 ? "" : "s"} and survive a server
              restart.
            </div>
            <div className="text-xs text-muted-foreground">
              The Better Auth user and session tables are snapshotted to
              disk every 2 seconds, so a <code className="font-mono">pnpm dev</code>{" "}
              restart or a PM2 reload no longer signs anyone out. Active users
              also get a rolling refresh every 24 h, which effectively never
              expires for anyone who opens Evently at least once a month.
            </div>
          </div>
          <Badge variant="emerald">Persistent</Badge>
        </div>

        <div className="rounded-md border overflow-hidden divide-y">
          <div className="grid grid-cols-[1fr_auto] gap-3 items-center px-3 py-2">
            <div>
              <div className="font-mono text-xs">SESSION_DURATION_DAYS</div>
              <div className="text-[0.7rem] text-muted-foreground">
                How long an inactive cookie remains valid. Default 30 days.
              </div>
            </div>
            <Badge variant={process.env.SESSION_DURATION_DAYS ? "signal" : "muted"}>
              {sessionDurationDays} days
            </Badge>
          </div>
          <div className="grid grid-cols-[1fr_auto] gap-3 items-center px-3 py-2">
            <div>
              <div className="font-mono text-xs">Session storage</div>
              <div className="text-[0.7rem] text-muted-foreground">
                Sign-in sessions live in the PostgreSQL database, so
                restarts and deploys don't sign anyone out.
              </div>
            </div>
            <Badge variant="signal">
              {sessionDbPath}
            </Badge>
          </div>
        </div>

        <div className="rounded-md bg-muted/40 border p-3 text-xs text-muted-foreground space-y-2">
          <div className="font-medium text-foreground">How to change the session duration</div>
          <ol className="list-decimal list-inside space-y-1">
            <li>
              Set <code className="font-mono">SESSION_DURATION_DAYS=&lt;days&gt;</code>{" "}
              in <code className="font-mono">.env.local</code> (dev) or on the VPS.
            </li>
            <li>
              Restart the app (<code className="font-mono">pnpm dev</code> locally,{" "}
              <code className="font-mono">pm2 restart evently</code> in
              production). Existing cookies keep their original expiry;
              new sign-ins use the new value.
            </li>
            <li>
              A full sign-out of every user (useful after a secret rotation)
              is <code className="font-mono">DELETE FROM session;</code> in the database.
            </li>
          </ol>
        </div>
      </CardContent>
    </Card>
  );
}
