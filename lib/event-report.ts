
import type { User } from "./types";
import { addOneDayISO, eventKeyOf } from "./kotg-client";
import { APPROVAL_STAGE_LABEL, stageOf } from "./approval";
import { EVENT_STATUSES } from "./constants";
import { getKotgBookingsWithClients } from "./google-sheets";
import type { KotgBookingWithClient } from "./google-sheets-types";
import { reconcileKotgBookings } from "./kotg-sync";
import {
  filterVisibleBookings,
  isVisibleBookingStatus,
  kotgDisplayTitle,
  kotgOrganizerLabel,
  mapKotgBookingToEventStatus,
  normalizeSheetDate,
  sumShadowBudget,
} from "./kotg-projection";
import { visibleDeptKeysForShadow } from "./kotg-permissions";
import { getShadowEvent } from "./shadow-events";
import { getAllUsers } from "./store";
import { canViewBudget } from "./permissions";
import { visibleInventoryDeptsForUser } from "./inventory-permissions";
import { getEventInventory, listCatalogItems } from "./inventory-store";
import { appliesToAllDates, EMPTY_TICK } from "./inventory-types";
import { formatBND, formatDate } from "./utils";

/**
 * Read-only, serialisable snapshot of one event for the per-event report
 * page (/reports/[id]) and its PDF download. Built server-side so the
 * permission rules (which roster / inventory departments and whether
 * budget figures are visible) are applied before anything reaches the
 * browser.
 */
export interface EventReport {
  bookingId: string;
  eventName: string;
  refNos: string[];
  statusLabel: string;
  approvalLabel: string | null;
  approvalTrail: { label: string; name: string; at: string }[];
  startDate: string;
  endDate: string;
  dayCount: number;
  venue: string;
  client: string;
  services: { service: string; notes: string }[];
  booking: { label: string; value: string }[];
  contact: { label: string; value: string }[];
  budget: { label: string; value: string }[] | null;
  rosters: {
    dept: string;
    state: "Completed" | "Draft" | "Not started";
    completedAt: string | null;
    showMeals: boolean;
    rows: { date: string; time: string; staff: string; staffDept: string; meals: string }[];
  }[];
  inventory: {
    dept: string;
    perDate: boolean;
    listings: {
      label: string;
      rows: { item: string; required: boolean; quantity: number; prepared: boolean; atWarehouse: boolean }[];
    }[];
  }[];
  generatedAt: string;
}

function dayLabel(iso: string): string {
  return formatDate(iso, { weekday: "short" });
}

export async function buildEventReport(user: User, bookingId: string): Promise<EventReport | null> {
  let bookings: KotgBookingWithClient[];
  try {
    const raw = await getKotgBookingsWithClients();
    reconcileKotgBookings(raw);
    bookings = filterVisibleBookings(raw);
  } catch {
    return null;
  }
  const kotg = bookings.find((b) => b.booking.BookingID === bookingId);
  if (!kotg || !isVisibleBookingStatus(kotg.booking.Status)) return null;

  // Whole event = every booking sharing the EventID.
  const eventId = kotg.booking.EventID?.trim() ?? "";
  const group = eventId
    ? bookings.filter((b) => (b.booking.EventID ?? "").trim() === eventId)
    : [kotg];
  const dateOf = (raw: string | undefined) => normalizeSheetDate(raw ?? "") ?? "";
  group.sort((a, b) => dateOf(a.booking.StartDate).localeCompare(dateOf(b.booking.StartDate)));

  const starts = group.map((b) => dateOf(b.booking.StartDate)).filter(Boolean).sort();
  const ends = group.map((b) => dateOf(b.booking.EndDate || b.booking.StartDate)).filter(Boolean).sort();
  const first = starts[0] ?? "";
  const last = ends[ends.length - 1] ?? first;
  const eventDates: string[] = [];
  if (first) {
    const stop = last >= first ? last : first;
    for (let d = first; d <= stop && eventDates.length < 92; d = addOneDayISO(d)) eventDates.push(d);
  }

  const eventKey = eventKeyOf(kotg);
  const shadow = getShadowEvent(eventKey);
  const workflow = shadow?.approvalWorkflow;
  const stage = stageOf(workflow);
  const statuses = group.map((b) =>
    mapKotgBookingToEventStatus(b.booking.Status, shadow?.eventlyStatus, b.booking.EndDate, stage),
  );
  const status = statuses.find((s) => s !== "COMPLETED") ?? statuses[0];

  const approvalTrail: EventReport["approvalTrail"] = [];
  if (workflow?.submitted) approvalTrail.push({ label: "Submitted", ...workflow.submitted });
  if (workflow?.firstApproval && stage !== "PENDING_FIRST")
    approvalTrail.push({ label: "First approval", ...workflow.firstApproval });
  if (workflow?.secondApproval && stage === "FULLY_APPROVED")
    approvalTrail.push({ label: "Second approval", ...workflow.secondApproval });

  const showBudget = canViewBudget(user);
  const price = group.reduce((sum, b) => {
    const n = Number.parseFloat((b.booking.Price ?? "").replace(/[^\d.-]/g, ""));
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);

  const booking: EventReport["booking"] = [
    { label: "Event ID", value: eventId || "—" },
    { label: "Booking status", value: kotg.booking.Status || "—" },
    { label: "Confirmation", value: kotg.booking.ConfirmationStatus || "—" },
    { label: "Quantity", value: kotg.booking.Quantity || "—" },
    { label: "Days of week", value: kotg.booking.DaysOfWeek || "—" },
  ];
  if (kotg.customPackage) booking.push({ label: "Custom package", value: kotg.customPackage.PackageName });
  if (showBudget)
    booking.push({
      label: group.length > 1 ? "Total price" : "Booking price",
      value: price > 0 ? formatBND(price) : kotg.booking.Price || "—",
    });

  const contact: EventReport["contact"] = [
    { label: "Company", value: kotg.client?.CompanyName || "—" },
    { label: "Client name", value: kotg.client?.ClientName || "—" },
    { label: "Contact person", value: kotg.client?.ContactPerson || kotg.booking.ContactPersonName || "—" },
    { label: "Email", value: kotg.client?.Email || kotg.booking.ContactPersonEmail || "—" },
    { label: "Phone", value: kotg.client?.Phone || "—" },
  ];
  if (kotg.booking.AgentEmail) contact.push({ label: "Sales agent", value: kotg.booking.AgentEmail });

  let budget: EventReport["budget"] = null;
  if (showBudget) {
    const sums = sumShadowBudget(shadow);
    budget = [
      { label: "Meal allowance (HR)", value: formatBND(sums.mealAllowanceBND) },
      { label: "Overtime", value: formatBND(sums.overtimeBND) },
      { label: "Estimated total", value: formatBND(sums.totalEstBND) },
    ];
  }

  // Rosters — departments this user may see, every shift in date order.
  const usersById = new Map(getAllUsers().map((u) => [u.id, u]));
  const mealTicks = shadow?.hr?.mealTicks ?? {};
  const rosters: EventReport["rosters"] = visibleDeptKeysForShadow(user).map((dept) => {
    const block = shadow?.rosterByDept[dept];
    const slots = [...(block?.slots ?? [])].sort(
      (a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start),
    );
    return {
      dept,
      state: block?.completed ? "Completed" : slots.length > 0 ? "Draft" : "Not started",
      completedAt: block?.completedAt ?? null,
      showMeals: showBudget,
      rows: slots.map((s) => {
        const staff = s.staffUserId ? usersById.get(s.staffUserId) : undefined;
        const t = mealTicks[s.id];
        return {
          date: s.date ? dayLabel(s.date) : "—",
          time: s.allDay ? "All day" : s.start && s.end ? `${s.start} – ${s.end}` : "—",
          staff: staff?.fullName ?? (s.staffUserId || "Unassigned"),
          staffDept: staff?.department ?? "—",
          meals: t ? [t.am && "AM", t.pm && "PM"].filter(Boolean).join(" + ") || "—" : "—",
        };
      }),
    };
  });

  // Inventory — only items in use (required, counted or ticked).
  const invDepts = visibleInventoryDeptsForUser(user);
  const record = getEventInventory(eventKey);
  const catalog = listCatalogItems();
  const inventory: EventReport["inventory"] = invDepts.map((dept) => {
    const items = catalog.filter((i) => i.dept === dept).sort((a, b) => a.name.localeCompare(b.name));
    const perDate = !appliesToAllDates(record, dept) && eventDates.length > 0;
    const sheets = perDate
      ? eventDates.map((d) => ({ label: dayLabel(d), ticks: record.ticksByDate[d] ?? {} }))
      : [{ label: "All dates", ticks: record.ticks }];
    return {
      dept,
      perDate,
      listings: sheets.map((sh) => ({
        label: sh.label,
        rows: items
          .map((i) => ({ item: i.name, ...(sh.ticks[i.id] ?? EMPTY_TICK) }))
          .filter((r) => r.required || r.quantity > 0 || r.prepared || r.atWarehouse)
          .map((r) => ({
            item: r.item,
            required: r.required,
            quantity: r.quantity,
            prepared: r.prepared,
            atWarehouse: r.atWarehouse,
          })),
      })),
    };
  });

  return {
    bookingId,
    eventName: group.find((b) => b.event?.EventName?.trim())?.event?.EventName?.trim() || kotgDisplayTitle(kotg),
    refNos: [...new Set(group.map((b) => b.booking.QuotationNumber).filter(Boolean))],
    statusLabel: EVENT_STATUSES.find((s) => s.value === status)?.label ?? status,
    approvalLabel: stage === "DRAFT" ? null : APPROVAL_STAGE_LABEL[stage],
    approvalTrail,
    startDate: first ? formatDate(first) : "TBC",
    endDate: last ? formatDate(last) : "TBC",
    dayCount: eventDates.length,
    venue: [...new Set(group.map((b) => b.booking.LocationDetails).filter(Boolean))].join(", ") || "TBC",
    client: kotgOrganizerLabel(kotg),
    services: group.map((b) => ({ service: b.booking.ServiceName || "—", notes: b.booking.Notes?.trim() || "—" })),
    booking,
    contact,
    budget,
    rosters,
    inventory,
    generatedAt: new Date().toISOString(),
  };
}
