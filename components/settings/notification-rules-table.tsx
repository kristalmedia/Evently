"use client";

import { useMemo, useState } from "react";
import { Bell, Check, Info, Loader2, Lock, Save } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiPath } from "@/lib/api-path";
import { cn } from "@/lib/utils";
import {
  ALERT_ACTIONS,
  ALERT_TARGETS,
  type AlertAction,
  type AlertRules,
  type AlertTarget,
} from "@/lib/notification-rules";

/** Settings → Notifications: Actions × Targets × Email. */
export function NotificationRulesTable({
  initialRules,
  emailLive,
}: {
  initialRules: AlertRules;
  /** Email delivery is configured and switched on. */
  emailLive: boolean;
}) {
  const [saved, setSaved] = useState(initialRules);
  const [rules, setRules] = useState(initialRules);
  const [busy, setBusy] = useState(false);
  const dirty = useMemo(() => JSON.stringify(rules) !== JSON.stringify(saved), [rules, saved]);

  function toggleTarget(action: AlertAction, target: AlertTarget) {
    setRules((r) => {
      const cur = r[action].targets;
      // "All users" is exclusive: picking it clears the others, and picking
      // any other target clears "All users".
      const targets: AlertTarget[] = cur.includes(target)
        ? cur.filter((t) => t !== target)
        : target === "ALL_USERS"
          ? ["ALL_USERS"]
          : [...cur.filter((t) => t !== "ALL_USERS"), target];
      return { ...r, [action]: { ...r[action], targets } };
    });
  }

  function setEmail(action: AlertAction, email: boolean) {
    setRules((r) => ({ ...r, [action]: { ...r[action], email } }));
  }

  async function save() {
    setBusy(true);
    try {
      const res = await fetch(apiPath("/api/settings/notifications"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setSaved(data.rules);
      setRules(data.rules);
      toast.success("Notification settings saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Bell className="h-4 w-4 text-accent" />
          Notifications
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Choose who is alerted for each action, and whether the alert is also emailed. Everyone
          picked always gets the in-app notification (bell).
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {!emailLive && (
          <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              Email delivery is switched off, so ticked Email boxes are saved but nothing is sent
              yet. See <span className="font-medium text-foreground">Email delivery</span> to turn it on.
            </span>
          </div>
        )}

        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[38%]">Actions</TableHead>
                <TableHead>Targets</TableHead>
                <TableHead className="w-20 text-center">Email</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ALERT_ACTIONS.map((a) => {
                const rule = rules[a.value];
                return (
                  <TableRow key={a.value} className="align-top">
                    <TableCell>
                      <div className="font-medium">{a.label}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">{a.description}</div>
                    </TableCell>
                    <TableCell>
                      {a.fixedTargets ? (
                        <div className="inline-flex items-center gap-1.5 rounded-full border bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground">
                          <Lock className="h-3 w-3" />
                          {a.fixedTargets}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {ALERT_TARGETS.map((t) => {
                            const on = rule.targets.includes(t.value);
                            return (
                              <button
                                key={t.value}
                                type="button"
                                aria-pressed={on}
                                onClick={() => toggleTarget(a.value, t.value)}
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors",
                                  on
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-input text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                              >
                                {on && <Check className="h-3 w-3" />}
                                {t.label}
                              </button>
                            );
                          })}
                          {rule.targets.length === 0 && (
                            <span className="self-center text-xs text-rose-600 dark:text-rose-400">
                              Nobody is alerted
                            </span>
                          )}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      <Checkbox
                        checked={rule.email}
                        onCheckedChange={(v) => setEmail(a.value, v === true)}
                        aria-label={`Email for ${a.label}`}
                        className="mt-0.5"
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            The person who submitted an event is always kept informed of its approval progress.
          </p>
          <div className="flex items-center gap-2">
            {dirty && (
              <Button variant="ghost" size="sm" onClick={() => setRules(saved)} disabled={busy}>
                Discard
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={!dirty || busy} className="gap-1.5">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save changes
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
