"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpDown, Eye, MapPin, Pencil, Search, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { StatusBadge } from "@/components/shared/status-badge";
import { OnAirPill } from "@/components/shared/broadcast-marks";
import { EVENT_STATUSES } from "@/lib/constants";
import { formatDate } from "@/lib/utils";
import type { EventListRow, EventStatus } from "@/lib/types";

/** Column sort keys. Event Type / Priority / Details were dropped from
 *  the table (Nov 2026 cleanup), so the only sortable columns left are
 *  the ones that correspond to a stable backing field on EventListRow:
 *  Event Name, Date (startDate), and Status. */
type SortKey = "eventName" | "startDate" | "status";

/** Status filter value. COMPLETED is intentionally not an option here —
 *  the /events server page strips end-date-in-past rows BEFORE handing
 *  them to this component, so the dropdown only lets you narrow to
 *  specific ongoing/upcoming sub-statuses. The archive lives on the
 *  Dashboard's Recent-events panel and on /reports. */
type StatusFilter = EventStatus | "ALL";

export function EventsTable({
  rows,
  canEdit,
  approverRole = null,
}: {
  rows: EventListRow[];
  /** Admin / Super Admin: show Edit buttons. */
  canEdit: boolean;
  /** First / Second Approver: show "Review" on events waiting for them. */
  approverRole?: "FIRST_APPROVER" | "SECOND_APPROVER" | null;
}) {
  const [q, setQ] = useState("");
  // Default: show every (non-past) row. Users typically want to see
  // the whole ongoing+upcoming pipeline at once; the narrower status
  // filters are opt-in.
  const [status, setStatus] = useState<StatusFilter>("ALL");
  /** Month filter: "ALL" or "YYYY-MM". */
  const [month, setMonth] = useState<string>("ALL");
  const [sortKey, setSortKey] = useState<SortKey>("startDate");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  // Build the list of months present in the data — sorted newest first.
  const monthOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      if (!r.startDate) continue;
      const d = new Date(r.startDate);
      if (Number.isNaN(d.getTime())) continue;
      set.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    return Array.from(set).sort().reverse();
  }, [rows]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    let list = rows;
    if (status !== "ALL") list = list.filter((r) => r.status === status);
    if (month !== "ALL") {
      list = list.filter((r) => {
        if (!r.startDate) return false;
        const d = new Date(r.startDate);
        if (Number.isNaN(d.getTime())) return false;
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        return key === month;
      });
    }
    if (query) {
      list = list.filter(
        (r) =>
          r.title.toLowerCase().includes(query) ||
          r.refNo.toLowerCase().includes(query) ||
          r.venue.toLowerCase().includes(query) ||
          r.organizer.toLowerCase().includes(query) ||
          (r.eventId?.toLowerCase().includes(query) ?? false) ||
          (r.eventName?.toLowerCase().includes(query) ?? false)
      );
    }
    const sorted = [...list].sort((a, b) => {
      let cmp = 0;
      if (sortKey === "eventName")
        cmp = (a.eventName ?? a.title).localeCompare(b.eventName ?? b.title);
      else if (sortKey === "startDate")
        cmp = +new Date(a.startDate) - +new Date(b.startDate);
      else if (sortKey === "status") cmp = a.status.localeCompare(b.status);
      return sortDir === "asc" ? cmp : -cmp;
    });
    return sorted;
  }, [q, status, month, sortKey, sortDir, rows]);

  function toggleSort(k: SortKey) {
    if (sortKey === k) setSortDir(sortDir === "asc" ? "desc" : "asc");
    else {
      setSortKey(k);
      setSortDir("asc");
    }
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search event id, name, ref, venue, organiser…"
            className="pl-9"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
          <SelectTrigger className="w-full sm:w-[200px]">
            <SelectValue placeholder="Filter status" />
          </SelectTrigger>
          <SelectContent>
            {/* Rows reaching this component are already pre-filtered to
                ongoing+upcoming (End Date >= today) by the /events page,
                so the dropdown only narrows WITHIN that pipeline. The
                CANCELLED and COMPLETED options are both hidden here —
                CANCELLED is filtered upstream too, and COMPLETED can
                never match a row that's reached us. Legacy statuses in
                the taxonomy (see lib/constants.ts) still render for
                other consumers. */}
            <SelectItem value="ALL">All ongoing</SelectItem>
            {EVENT_STATUSES.filter(
              (s) => s.value !== "CANCELLED" && s.value !== "COMPLETED",
            ).map((s) => (
              <SelectItem key={s.value} value={s.value}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger className="w-full sm:w-[180px]">
            <SelectValue placeholder="Filter month" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All months</SelectItem>
            {monthOptions.map((m) => {
              const [y, mm] = m.split("-");
              const label = new Date(+y, +mm - 1, 1).toLocaleDateString("en-GB", {
                month: "long",
                year: "numeric",
              });
              return (
                <SelectItem key={m} value={m}>
                  {label}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <div className="ml-auto text-xs callsign">
          {filtered.length} of {rows.length}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
          <TableHeader>
            <TableRow>
              {/* Event ID / Event Name — joined from the Events tab via
                  booking.EventID. Both render a dash for legacy rows
                  with no EventID. Event Type / Priority / Details
                  dropped Nov 2026; Actions column replaces Details. */}
              <TableHead>Event ID</TableHead>
              <TableHead>
                <button
                  onClick={() => toggleSort("eventName")}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  Event Name <ArrowUpDown className="h-3 w-3" />
                </button>
              </TableHead>
              <TableHead className="hidden md:table-cell">Venue</TableHead>
              <TableHead className="hidden lg:table-cell">Organiser</TableHead>
              <TableHead>
                <button
                  onClick={() => toggleSort("startDate")}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  Date <ArrowUpDown className="h-3 w-3" />
                </button>
              </TableHead>
              <TableHead>
                <button
                  onClick={() => toggleSort("status")}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  Status <ArrowUpDown className="h-3 w-3" />
                </button>
              </TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-center py-12 text-muted-foreground">
                  No events match your filters.
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((row) => (
                <TableRow key={row.id}>
                  {/* Event ID — monospace so the KM-EVT-UUID lines up
                      cleanly across rows; truncates with a tooltip
                      instead of wrapping (uuids are long). */}
                  <TableCell className="text-xs font-mono text-muted-foreground max-w-[180px]">
                    {row.eventId ? (
                      <span title={row.eventId} className="block truncate">
                        {row.eventId}
                      </span>
                    ) : (
                      <span className="opacity-60">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm max-w-[260px]">
                    {row.eventName ? (
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          title={row.eventName}
                          className="font-medium truncate"
                        >
                          {row.eventName}
                        </span>
                        {row.isLive && <OnAirPill />}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          title={row.title}
                          className="font-medium truncate text-muted-foreground"
                        >
                          {row.title}
                        </span>
                        {row.isLive && <OnAirPill />}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5" />
                      <span className="truncate">{row.venue}</span>
                    </div>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell text-sm text-muted-foreground">
                    {row.organizer}
                  </TableCell>
                  <TableCell className="text-sm">
                    {/* Multi-day bookings still render as ONE row — we
                        just surface the full span here so it reads as a
                        single multi-day event rather than looking like
                        a single-day one. Falls back to the start date
                        alone for single-day events. */}
                    {row.endDate && row.endDate !== row.startDate
                      ? `${formatDate(row.startDate)} → ${formatDate(row.endDate)}`
                      : formatDate(row.startDate)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={row.status} />
                  </TableCell>
                  <TableCell className="text-right">
                    {/* Edit goes to the event detail page (the edit
                        surface). View is disabled pending the Reports
                        page rework — once that lands, View becomes
                        the read-only presentation route. */}
                    <div className="inline-flex items-center gap-1 justify-end">
                      {canEdit && (
                        <Button
                          asChild
                          variant="outline"
                          size="sm"
                          className="gap-1"
                        >
                          <Link href={`/events/${row.id}`}>
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </Link>
                        </Button>
                      )}
                      {((approverRole === "FIRST_APPROVER" && row.status === "PENDING_FIRST_APPROVAL") ||
                        (approverRole === "SECOND_APPROVER" && row.status === "PARTIALLY_APPROVED")) && (
                        <Button asChild variant="accent" size="sm" className="gap-1">
                          <Link href={`/events/${row.id}`}>
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Review
                          </Link>
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="gap-1"
                        disabled
                        title="View will be enabled once the Reports page rework ships."
                      >
                        <Eye className="h-3.5 w-3.5" />
                        View
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        </div>
      </div>
    </div>
  );
}
