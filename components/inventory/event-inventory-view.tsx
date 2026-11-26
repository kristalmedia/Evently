"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Boxes, CalendarDays, Download, FileDown, Filter, Lock, Save } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiPath } from "@/lib/api-path";
import type { CatalogItem, EventInventoryTick } from "@/lib/inventory-types";
import { EMPTY_TICK } from "@/lib/inventory-types";
import { exportInventoryCsv, exportInventoryPdf } from "@/lib/inventory-export";
import { formatDate } from "@/lib/utils";

/** One department section of the checklist; `canEdit` computed server-side
 *  (department rules + the Manager approval lock). */
export interface EventInventorySection {
  dept: string;
  canEdit: boolean;
}

type Listing = Record<string, EventInventoryTick>;
type DeptFilter = "ALL" | string;

/** "Thu, 26 Nov 2026" — UTC so a bare YYYY-MM-DD never shifts a day. */
function dayLabel(d: string): string {
  return formatDate(d, { weekday: "short", timeZone: "UTC" });
}

/**
 * Inventory checklist on the event page.
 *
 * Each department has its own "Apply inventory listing to all dates" tick box
 * on its heading row. Ticked: ONE box headed "[Start date] - [End date]" with
 * one listing for the whole event. Unticked: one box per event day, each with
 * its own listing. Both sets of entries are stored, so switching back and
 * forth never loses anything. Only someone who can edit that department can
 * change its tick box.
 */
export function EventInventoryView({
  bookingId,
  displayTitle,
  clientName,
  venue,
  dates,
  statusLabel,
  items,
  initialApplyAllDatesByDept,
  initialTicks,
  initialTicksByDate,
  sections,
  locked = false,
}: {
  bookingId: string;
  displayTitle: string;
  clientName?: string;
  venue?: string;
  /** Every event day, YYYY-MM-DD, in order. Empty when the dates are TBC. */
  dates: string[];
  statusLabel?: string;
  items: CatalogItem[];
  initialApplyAllDatesByDept: Record<string, boolean>;
  initialTicks: Listing;
  initialTicksByDate: Record<string, Listing>;
  /** Departments this viewer may see, in display order. */
  sections: EventInventorySection[];
  /** Event is Manager-approved: everything read-only. */
  locked?: boolean;
}) {
  const router = useRouter();
  const editableDepts = useMemo(
    () => new Set(sections.filter((s) => !locked && s.canEdit).map((s) => s.dept)),
    [sections, locked],
  );
  const canEditAny = editableDepts.size > 0;

  const [applyAllByDept, setApplyAllByDept] = useState<Record<string, boolean>>(initialApplyAllDatesByDept);
  const [ticks, setTicks] = useState<Listing>(initialTicks);
  const [ticksByDate, setTicksByDate] = useState<Record<string, Listing>>(initialTicksByDate);
  const [busy, setBusy] = useState(false);
  const [deptFilter, setDeptFilter] = useState<DeptFilter>("ALL");

  /** One whole-event listing for this department? Without event dates there
   *  is nothing to split by, so the single listing is used. */
  const applyAllFor = (dept: string) => applyAllByDept[dept] ?? true;
  const singleListingFor = (dept: string) => applyAllFor(dept) || dates.length === 0;

  const startDate = dates[0];
  const endDate = dates[dates.length - 1];
  const rangeLabel = !startDate
    ? "Dates TBC"
    : startDate === endDate
      ? dayLabel(startDate)
      : `${dayLabel(startDate)} - ${dayLabel(endDate)}`;

  const accessibleDepts = useMemo(() => sections.map((s) => s.dept), [sections]);
  const visibleDepts = deptFilter === "ALL" ? accessibleDepts : [deptFilter];

  const grouped = useMemo(() => {
    const g = new Map<string, CatalogItem[]>();
    for (const s of sections) g.set(s.dept, []);
    for (const item of items) g.get(item.dept)?.push(item);
    for (const [, list] of g) {
      list.sort((a, b) => {
        if (a.isSeed !== b.isSeed) return a.isSeed ? -1 : 1;
        return a.id.localeCompare(b.id);
      });
    }
    return g;
  }, [items, sections]);

  /** date === null → the whole-event listing. */
  function tickFor(date: string | null, itemId: string): EventInventoryTick {
    const listing = date === null ? ticks : ticksByDate[date] ?? {};
    return listing[itemId] ?? EMPTY_TICK;
  }

  function updateTick(date: string | null, itemId: string, patch: Partial<EventInventoryTick>) {
    if (date === null) {
      setTicks((prev) => ({ ...prev, [itemId]: { ...(prev[itemId] ?? EMPTY_TICK), ...patch } }));
    } else {
      setTicksByDate((prev) => {
        const day = prev[date] ?? {};
        return { ...prev, [date]: { ...day, [itemId]: { ...(day[itemId] ?? EMPTY_TICK), ...patch } } };
      });
    }
  }

  async function save() {
    setBusy(true);
    try {
      // Only the departments this user can edit: each one's tick box, plus
      // its items in whichever mode that department is showing.
      const mine = items.filter((i) => editableDepts.has(i.dept));
      const single = mine.filter((i) => singleListingFor(i.dept));
      const perDay = mine.filter((i) => !singleListingFor(i.dept));
      const payload = {
        applyAllDatesByDept: Object.fromEntries(
          Array.from(editableDepts).map((d) => [d, applyAllFor(d)]),
        ),
        ticks: Object.fromEntries(single.map((i) => [i.id, tickFor(null, i.id)])),
        ticksByDate: Object.fromEntries(
          perDay.length === 0
            ? []
            : dates.map((d) => [d, Object.fromEntries(perDay.map((i) => [i.id, tickFor(d, i.id)]))]),
        ),
      };
      const res = await fetch(apiPath(`/api/inventory/event/${bookingId}`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to save");
      }
      const { record } = await res.json();
      setTicks(record.ticks ?? {});
      setApplyAllByDept(record.applyAllDatesByDept ?? {});
      setTicksByDate(record.ticksByDate ?? {});
      toast.success("Inventory checklist saved", { position: "bottom-center" });
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function exportBundle() {
    const visibleItems = items.filter((i) => visibleDepts.includes(i.dept));
    return {
      bookingId,
      displayTitle,
      clientName,
      venue,
      startDate,
      endDate,
      statusLabel,
      items: visibleItems,
      sheets: [
        { label: rangeLabel, items: visibleItems.filter((i) => singleListingFor(i.dept)), ticks },
        ...dates.map((d) => ({
          label: dayLabel(d),
          items: visibleItems.filter((i) => !singleListingFor(i.dept)),
          ticks: ticksByDate[d] ?? {},
        })),
      ].filter((sheet) => sheet.items.length > 0),
    };
  }

  /** Boxes for one department: one whole-event box, or one per day. */
  const boxesFor = (dept: string): { key: string; label: string; date: string | null }[] =>
    singleListingFor(dept)
      ? [{ key: "all", label: rangeLabel, date: null }]
      : dates.map((d) => ({ key: d, label: dayLabel(d), date: d }));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2 flex-wrap">
          <Boxes className="h-4 w-4 text-accent" />
          <span>Inventory checklist</span>
          <span className="ml-auto flex flex-wrap items-center gap-2">
            <label
              htmlFor="inventory-dept-filter"
              className="inline-flex items-center gap-1 text-[0.65rem] font-mono uppercase tracking-widest text-muted-foreground"
            >
              <Filter className="h-3 w-3" />
              Dept
            </label>
            <select
              id="inventory-dept-filter"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              aria-label="Filter checklist by department"
            >
              <option value="ALL">All departments</option>
              {accessibleDepts.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
            <Button variant="outline" size="sm" onClick={() => exportInventoryCsv(exportBundle())} className="gap-1.5">
              <FileDown className="h-3.5 w-3.5" />
              Export CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  await exportInventoryPdf(exportBundle());
                } catch (e) {
                  toast.error(`PDF export failed: ${(e as Error).message}`);
                }
              }}
              className="gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              Export PDF
            </Button>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {dates.length === 0 && (
          <div className="text-xs text-muted-foreground">
            Event dates are TBC in the Magnet sheet — each department shows one listing until they are set.
          </div>
        )}

        {visibleDepts.map((dept) => {
          const list = grouped.get(dept) ?? [];
          const canEdit = editableDepts.has(dept);
          return (
            <div key={dept} className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <span>{dept}</span>
                {!canEdit && (
                  <span className="inline-flex items-center gap-1 text-[0.65rem] font-mono font-normal uppercase tracking-widest text-muted-foreground">
                    <Lock className="h-3 w-3" />
                    read-only
                  </span>
                )}
                {list.length > 0 && (
                  <label className="ml-auto inline-flex items-center gap-2 text-sm font-normal cursor-pointer select-none">
                    <Checkbox
                      checked={applyAllFor(dept)}
                      disabled={!canEdit || busy}
                      onCheckedChange={(v) =>
                        setApplyAllByDept((prev) => ({ ...prev, [dept]: v === true }))
                      }
                      aria-label={`Apply ${dept} inventory listing to all dates`}
                    />
                    Apply inventory listing to all dates
                  </label>
                )}
              </div>

              {list.length === 0 ? (
                <div className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">
                  No inventory assets registered for {dept}.
                </div>
              ) : (
                boxesFor(dept).map((box) => (
                  <div key={box.key} className="rounded-lg border p-3 space-y-2">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <CalendarDays className="h-3.5 w-3.5 text-accent" />
                      <span>{box.label}</span>
                    </div>
                    <div className="rounded-md border overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/40 text-xs">
                          <tr>
                            <th className="text-left px-2 py-1.5">Items</th>
                            <th className="w-24 text-center px-2 py-1.5">Required?</th>
                            <th className="w-20 text-center px-2 py-1.5">Quantity</th>
                            <th className="w-24 text-center px-2 py-1.5">Prepared?</th>
                            <th className="w-32 text-center px-2 py-1.5">Item at Warehouse?</th>
                          </tr>
                        </thead>
                        <tbody>
                          {list.map((item) => {
                            const t = tickFor(box.date, item.id);
                            return (
                              <tr key={item.id} className="border-t">
                                <td className="px-2 py-1.5">{item.name}</td>
                                <td className="text-center px-2 py-1.5">
                                  <Checkbox
                                    checked={t.required}
                                    disabled={!canEdit}
                                    onCheckedChange={(v) => updateTick(box.date, item.id, { required: v === true })}
                                    aria-label={`Required: ${item.name}`}
                                  />
                                </td>
                                <td className="text-center px-2 py-1.5">
                                  <Input
                                    type="number"
                                    min={0}
                                    step={1}
                                    value={t.quantity}
                                    disabled={!canEdit}
                                    onChange={(e) =>
                                      updateTick(box.date, item.id, {
                                        quantity: Math.max(0, Number(e.target.value) || 0),
                                      })
                                    }
                                    className="h-8 text-sm text-center w-16 mx-auto"
                                    aria-label={`Quantity: ${item.name}`}
                                  />
                                </td>
                                <td className="text-center px-2 py-1.5">
                                  <Checkbox
                                    checked={t.prepared}
                                    disabled={!canEdit}
                                    onCheckedChange={(v) => updateTick(box.date, item.id, { prepared: v === true })}
                                    aria-label={`Prepared: ${item.name}`}
                                  />
                                </td>
                                <td className="text-center px-2 py-1.5">
                                  <Checkbox
                                    checked={t.atWarehouse}
                                    disabled={!canEdit}
                                    onCheckedChange={(v) => updateTick(box.date, item.id, { atWarehouse: v === true })}
                                    aria-label={`At warehouse: ${item.name}`}
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))
              )}
            </div>
          );
        })}

        {canEditAny && (
          <div className="flex items-center justify-end pt-2 border-t">
            <Button
              variant="accent"
              size="sm"
              onClick={save}
              disabled={busy}
              className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700"
            >
              <Save className="h-3.5 w-3.5" />
              {busy ? "Saving…" : "Save inventory"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
