"use client";

import { useRef, useState } from "react";
import { Loader2, RefreshCw, Save } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiPath } from "@/lib/api-path";
import { MAGNET_POLL_OPTIONS, type SystemSettings } from "@/lib/system-settings-types";

function minutesLabel(m: number) {
  return m === 60 ? "Every hour" : m === 1 ? "Every minute" : `Every ${m} minutes`;
}

export function SystemSettingsForm({ initial }: { initial: SystemSettings }) {
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const dirty = value.magnetPollMinutes !== saved.magnetPollMinutes;

  async function save() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const res = await fetch(apiPath("/api/settings/system"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setSaved(data.settings);
      setValue(data.settings);
      toast.success("System settings saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <RefreshCw className="h-4 w-4 text-accent" />
          Magnet event check
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          How often Evently checks Sales&apos; Magnet for newly confirmed (Active) events. This
          drives the &ldquo;New event created&rdquo; alert, even when nobody has Evently open.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">Check Magnet</span>
          <Select
            value={String(value.magnetPollMinutes)}
            onValueChange={(v) => setValue({ ...value, magnetPollMinutes: Number(v) })}
          >
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MAGNET_POLL_OPTIONS.map((m) => (
                <SelectItem key={m} value={String(m)}>
                  {minutesLabel(m)}
                  {m === 5 ? " (default)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          A new event is alerted at most this long after Sales saves it as Active. Opening Evently
          also checks (at most every 30 seconds), so alerts can arrive sooner. The new interval
          applies from the moment you save.
        </p>
        <div className="flex justify-end gap-2">
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => setValue(saved)} disabled={busy}>
              Discard
            </Button>
          )}
          <Button size="sm" onClick={save} disabled={!dirty || busy} className="gap-1.5">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save changes
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
