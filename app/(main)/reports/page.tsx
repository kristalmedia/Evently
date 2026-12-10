import { stageOf } from "@/lib/approval";
import { eventKeyOf } from "@/lib/kotg-client";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { ReportsWithAudit } from "@/components/reports/reports-with-audit";
import { requireSession } from "@/lib/auth";
import { can, canViewBudget } from "@/lib/permissions";
import { getAuditEntries } from "@/lib/store";
import { getKotgBookingsWithClients } from "@/lib/google-sheets";
import { reconcileKotgBookings } from "@/lib/kotg-sync";
import {
  filterVisibleBookings,
  inferKotgCategory,
  kotgDisplayTitle,
  mapKotgBookingToEventStatus,
  normalizeSheetDate,
  sumShadowBudget,
} from "@/lib/kotg-projection";
import { getShadowEvent } from "@/lib/shadow-events";
import type { KotgBookingWithClient } from "@/lib/google-sheets-types";
import type { ReportRow } from "@/components/reports/reports-view";
import { formatDate } from "@/lib/utils";

export default async function ReportsPage() {
  const { user } = await requireSession();
  if (!can(user, "reports.view")) redirect("/dashboard");

  const showBudget = canViewBudget(user);
  let bookings: KotgBookingWithClient[];
  try {
    const raw = await getKotgBookingsWithClients();
    reconcileKotgBookings(raw);
    // Only bookings linked to a Magnet event (EventID set).
    bookings = filterVisibleBookings(raw).filter((b) => b.booking.EventID?.trim());
  } catch {
    bookings = [];
  }

  // Server-side projection — omit financial fields entirely if user isn't
  // authorised. Sheet booking + shadow record are the source of truth;
  // there's no more Section-5-staff / Section-6-costs to sum from.
  // One row per EVENT, not per booking: Sales often books one service per
  // day under the same Magnet EventID. Bookings are grouped on EventID;
  // the row spans the earliest start to the latest end, and links to the
  // earliest booking (the event page shows the whole group). Rosters,
  // approval and budget live on the shared per-event record, so they are
  // counted once.
  const groups = new Map<string, KotgBookingWithClient[]>();
  for (const b of bookings) {
    const key = eventKeyOf(b);
    const list = groups.get(key);
    if (list) list.push(b);
    else groups.set(key, [b]);
  }
  const dateKey = (raw: string | undefined) => normalizeSheetDate(raw) ?? "";

  const rows: ReportRow[] = [...groups.entries()].map(([key, group]) => {
    const sorted = [...group].sort((x, y) =>
      dateKey(x.booking.StartDate).localeCompare(dateKey(y.booking.StartDate)),
    );
    const b = sorted[0];
    const shadow = getShadowEvent(key);
    const stage = stageOf(shadow?.approvalWorkflow);
    const statuses = sorted.map((g) =>
      mapKotgBookingToEventStatus(g.booking.Status, shadow?.eventlyStatus, g.booking.EndDate, stage),
    );
    // The event is only Completed once every day of it is.
    const status = statuses.find((st) => st !== "COMPLETED") ?? statuses[0];
    const starts = sorted.map((g) => dateKey(g.booking.StartDate)).filter(Boolean);
    const ends = sorted.map((g) => dateKey(g.booking.EndDate || g.booking.StartDate)).filter(Boolean);
    const minStart = starts.sort()[0];
    const maxEnd = ends.sort()[ends.length - 1];
    const refs = [...new Set(sorted.map((g) => g.booking.QuotationNumber).filter(Boolean))];
    const venues = [...new Set(sorted.map((g) => g.booking.LocationDetails).filter(Boolean))];
    // Attendance headcount lives on none of the new records — left null;
    // the reports table renders "—".
    const base: ReportRow = {
      id: b.booking.BookingID,
      refNo: refs.join(", ") || b.booking.BookingID,
      title: sorted.find((g) => g.event?.EventName?.trim())?.event?.EventName?.trim() || kotgDisplayTitle(b),
      venue: venues.join(", ") || "TBC",
      category: inferKotgCategory(b),
      startDate: formatDate(minStart || b.booking.StartDate),
      endDate: formatDate(maxEnd || b.booking.EndDate),
      status,
      priority: "MEDIUM",
      // Every Sheet booking is a paid engagement — the Sheet is the Sales
      // team's own commercial pipeline; there's no CSR path through it.
      classification: "COMMERCIAL",
      attendance: null,
    };
    if (showBudget) {
      const sums = sumShadowBudget(shadow);
      base.estCostBND = sums.totalEstBND;
      base.actCostBND = sums.totalActBND;
      base.overtimeBND = sums.overtimeBND;
      base.mealAllowanceBND = sums.mealAllowanceBND;
    }
    return base;
  });

  const auditEntries = await getAuditEntries(500);

  return (
    <div className="space-y-6">
      <div className="print:hidden">
        <PageHeader
          eyebrow="Analytics"
          title="Reports"
          description="KOTG booking analytics and audit log. Export any tab to CSV or PDF."
        />
      </div>
      <ReportsWithAudit
        rows={rows}
        showBudget={showBudget}
        auditEntries={auditEntries}
      />
    </div>
  );
}
