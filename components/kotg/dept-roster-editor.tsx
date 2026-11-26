"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, CheckCircle2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useDirectoryUsers } from "@/hooks/use-directory-users";
import type { DeptRoster, ShadowDeptKey } from "@/lib/shadow-events-types";
import type { RosterSlot } from "@/lib/types";
import { apiPath } from "@/lib/api-path";
import { formatDate } from "@/lib/utils";

function makeSlotId(): string {
  return `slot_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * One department's roster card on the event page.
 *
 * Layout: one box per event day, headed by the date ("Mon, 01 Dec 2026"),
 * built from the `dates` prop (every day from the event's first start to its
 * last end). Each box holds that day's shifts — Start, End, Staff, Delete —
 * and its own "Add shift" button. The shift's date is implied by the box, so
 * there is no date field on the row.
 *
 * Shifts saved on a day that is no longer inside the event's range (e.g. the
 * Sheet dates moved) are still shown in an extra box labelled with their date,
 * so nothing silently disappears.
 *
 * The Staff picker lists only users whose department is this card's
 * department. A shift already assigned to someone outside the department
 * keeps showing that person so the existing assignment stays visible.
 *
 * Save Draft / Mark complete send the whole card to the roster API; editing is
 * gated by `readOnly` (department rules + approval lock, computed server-side).
 */
export function DeptRosterEditor({
  bookingId,
  deptKey,
  initial,
  dates,
  readOnly = false,
}: {
  bookingId: string;
  deptKey: ShadowDeptKey;
  initial: DeptRoster;
  /** Every event day, YYYY-MM-DD, in order. Empty when the dates are TBC. */
  dates: string[];
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [slots, setSlots] = useState<RosterSlot[]>(initial.slots);
  const [busy, setBusy] = useState(false);
  const { users } = useDirectoryUsers();

  // Only this department's staff.
  const deptUsers = useMemo(
    () =>
      users
        .filter((u) => u.department === deptKey)
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [users, deptKey],
  );

  // Event days first (numbered), then any extra day that still has shifts.
  const days = useMemo(() => {
    const inRange = new Set(dates);
    const extra = Array.from(
      new Set(slots.map((s) => s.date).filter((d) => d && !inRange.has(d))),
    ).sort();
    return [
      ...dates.map((date) => ({ date, extra: false })),
      ...extra.map((date) => ({ date, extra: true })),
    ];
  }, [dates, slots]);

  function addSlot(date: string) {
    setSlots((prev) => [
      ...prev,
      { id: makeSlotId(), date, start: "09:00", end: "17:00" },
    ]);
  }

  function updateSlot(id: string, patch: Partial<RosterSlot>) {
    setSlots((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function removeSlot(id: string) {
    setSlots((prev) => prev.filter((s) => s.id !== id));
  }

  async function put(complete: boolean) {
    setBusy(true);
    try {
      const res = await fetch(apiPath(`/api/kotg/${bookingId}/roster`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deptKey,
          roster: {
            slots,
            staff: initial.staff,
            completed: complete ? true : initial.completed,
          },
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed");
      toast.success(
        complete ? `${deptKey} roster marked complete` : `${deptKey} roster saved as draft`,
        { position: "bottom-center" },
      );
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const canComplete = !initial.completed && !readOnly && slots.length > 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center justify-between gap-2">
          <span>{deptKey}</span>
          {initial.completed ? (
            <span className="text-xs font-normal text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Published
            </span>
          ) : (
            <span className="text-xs font-normal text-muted-foreground inline-flex items-center gap-1">
              Draft
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {days.length === 0 && (
          <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            Event dates are TBC in the Magnet sheet — shifts can be added once
            the start and end dates are set.
          </div>
        )}

        {days.map((day) => {
          const daySlots = slots.filter((s) => s.date === day.date);
          return (
            <div
              key={day.date}
              className={`rounded-lg border p-3 space-y-2 ${day.extra ? "border-amber-500/40" : ""}`}
            >
              <div className="flex items-center gap-2 text-sm font-medium">
                <CalendarDays className="h-3.5 w-3.5 text-accent" />
                <span>{formatDate(day.date, { weekday: "short", timeZone: "UTC" })}</span>
                {day.extra && (
                  <span className="text-xs font-normal text-amber-700 dark:text-amber-400">
                    outside event dates
                  </span>
                )}
              </div>

              {daySlots.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  No shifts on this day.
                </div>
              ) : (
                <div className="space-y-2">
                  {daySlots.map((s) => {
                    const assigned = s.staffUserId
                      ? users.find((u) => u.id === s.staffUserId)
                      : undefined;
                    const outsideDept =
                      !!s.staffUserId && !deptUsers.some((u) => u.id === s.staffUserId);
                    return (
                      <div
                        key={s.id}
                        className="grid gap-2 grid-cols-1 sm:grid-cols-[6.5rem_6.5rem_minmax(0,1fr)_auto] items-center min-w-0 overflow-hidden"
                      >
                        <Input
                          type="time"
                          value={s.start}
                          onChange={(e) => updateSlot(s.id, { start: e.target.value })}
                          disabled={readOnly}
                          aria-label="Start time"
                        />
                        <Input
                          type="time"
                          value={s.end}
                          onChange={(e) => updateSlot(s.id, { end: e.target.value })}
                          disabled={readOnly}
                          aria-label="End time"
                        />
                        <select
                          className="h-9 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm truncate"
                          value={s.staffUserId ?? ""}
                          onChange={(e) => updateSlot(s.id, { staffUserId: e.target.value })}
                          disabled={readOnly}
                          aria-label="Staff"
                          title={assigned?.fullName ?? (s.staffUserId || undefined)}
                        >
                          <option value="">— select staff —</option>
                          {deptUsers.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.fullName}
                            </option>
                          ))}
                          {outsideDept && (
                            <option value={s.staffUserId}>
                              {assigned
                                ? `${assigned.fullName} (${assigned.department})`
                                : `(unresolved) ${s.staffUserId}`}
                            </option>
                          )}
                        </select>
                        {!readOnly && (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => removeSlot(s.id)}
                            aria-label="Remove shift"
                          >
                            <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {!readOnly && !day.extra && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => addSlot(day.date)}
                  disabled={busy}
                  className="gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add shift
                </Button>
              )}
            </div>
          );
        })}

        {!readOnly && deptUsers.length === 0 && users.length > 0 && (
          <div className="text-xs text-amber-700 dark:text-amber-400">
            No users are assigned to the {deptKey} department yet — assign
            them on the Users page to pick them here.
          </div>
        )}

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t">
            <div className="ml-auto flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => put(false)}
                disabled={busy}
                className="gap-1.5"
              >
                <Save className="h-3.5 w-3.5" />
                {busy ? "Saving…" : initial.completed ? "Save changes" : "Save Draft"}
              </Button>
              {!initial.completed && (
                <Button
                  variant="accent"
                  size="sm"
                  onClick={() => {
                    if (
                      !confirm(
                        `Mark ${deptKey} roster complete? This publishes it and moves the workflow forward — you can still come back and edit it afterward if something needs correcting. When every department that started a roster has completed it, HR unlocks next.`,
                      )
                    ) {
                      return;
                    }
                    put(true);
                  }}
                  disabled={busy || !canComplete}
                  className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Mark complete
                </Button>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
