import Link from "next/link";
import { addOneDayISO, eventKeyOf } from "@/lib/kotg-client";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  ClipboardList,
  Coins,
  DollarSign,
  Info,
  LockKeyhole,
  MapPin,
  Phone,
  User as UserIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { OnAirPill } from "@/components/shared/broadcast-marks";
import { requireSession } from "@/lib/auth";
import {
  canApproveEvent,
  canEditEvent,
  canViewBudget,
  isSuperAdmin,
} from "@/lib/permissions";
import { getAllUsers } from "@/lib/store";
import {
  canEditDept,
  canEditHr,
  canEditHrOvertime,
  canEditSalesBlocks,
  canSeeHrBlock,
  canSeeSalesBlocks,
  OWNER_DEPARTMENT,
  visibleDeptKeysForShadow,
} from "@/lib/kotg-permissions";
import { getKotgBookingsWithClients } from "@/lib/google-sheets";
import { reconcileKotgBookings } from "@/lib/kotg-sync";
import {
  filterVisibleBookings,
  isVisibleBookingStatus,
  kotgDisplayTitle,
  kotgOrganizerLabel,
  mapKotgBookingToEventStatus,
  normalizeSheetDate,
  projectKotgBookingRow,
  sumShadowBudget,
} from "@/lib/kotg-projection";
import {
  getOrCreateShadowEvent,
  rosterDepartmentNames,
} from "@/lib/shadow-events";
import type { ShadowEventEventlyStatus } from "@/lib/shadow-events-types";
import { EMPTY_AUTHORITY_APPROVAL, EMPTY_GAMES_SELECTION } from "@/lib/shadow-events-types";
import type { KotgBookingWithClient } from "@/lib/google-sheets-types";
import { DeptRosterEditor } from "@/components/kotg/dept-roster-editor";
import { HrEditor, type FlatRosterRow } from "@/components/kotg/hr-editor";
import { ConfirmedRosterEditor } from "@/components/kotg/confirmed-roster-editor";
import { AuthorityApprovalEditor } from "@/components/kotg/authority-approval-editor";
import { GamesSelectionEditor } from "@/components/kotg/games-selection-editor";
import { EventInventoryView } from "@/components/inventory/event-inventory-view";
import { listCatalogItems, getEventInventory } from "@/lib/inventory-store";
import { EVENT_STATUSES } from "@/lib/constants";
import {
  canEditInventoryDept,
  canViewAnyInventoryDept,
  visibleInventoryDeptsForUser,
} from "@/lib/inventory-permissions";
import { ApprovalButton } from "@/components/events/approval-button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatBND, formatDate } from "@/lib/utils";

const EVENTLY_STATUS_LABEL: Record<ShadowEventEventlyStatus, string> = {
  ACTIVE: "Active — awaiting Managers",
  MANAGERS_IN_PROGRESS: "Managers in progress",
  HR_UNLOCKED: "HR filling meal allowance",
  // FINANCE_UNLOCKED still exists in the type for backward compat but
  // computeEventlyStatus no longer produces it — kept here as a graceful
  // label in case an older shadow record round-trips through the type.
  FINANCE_UNLOCKED: "Finance review (legacy)",
  PUBLISHED: "Published",
};

export default async function EventDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { user } = await requireSession();
  const { id: bookingId } = await params;

  // The event id is now the Sheet BookingID — look it up in the live
  // KOTG bookings feed. Missing → notFound.
  let bookings: KotgBookingWithClient[];
  try {
    const raw = await getKotgBookingsWithClients();
    reconcileKotgBookings(raw);
    bookings = filterVisibleBookings(raw);
  } catch {
    // A Sheet outage shouldn't 500 an event detail page — degrade to
    // notFound so the router shows the standard 404 rather than throwing.
    bookings = [];
  }
  const kotg = bookings.find((b) => b.booking.BookingID === bookingId);
  // notFound both when the booking id is unknown AND when a cancelled
  // booking is targeted directly by URL — cancelled bookings shouldn't
  // be reachable through /events/[id] either.
  if (!kotg || !isVisibleBookingStatus(kotg.booking.Status)) notFound();

  // Consolidate every ACTIVE booking sharing this one's EventID. One
  // logical event in the Magnet DB can span several ServiceBookings
  // rows (different ServiceName / dates / price per row), and the
  // detail page shows that whole group — earliest start, latest end,
  // every row's (Service Type, Notes). When no EventID is set (legacy
  // bookings) the group is just this booking, so the page degrades
  // cleanly to the single-row view. The Status === Active filter
  // follows the spec: Cancelled/Completed rows in the same group are
  // ignored at group-build time.
  const currentEventId = kotg.booking.EventID?.trim() ?? "";
  const eventGroup = currentEventId
    ? bookings.filter(
        (b) =>
          (b.booking.EventID ?? "").trim() === currentEventId &&
          b.booking.Status.trim().toLowerCase() === "active",
      )
    : [kotg];
  // Guarantee the current booking is in the group even when its own
  // status is non-Active but the URL targeted it directly — keeps the
  // "every page renders something" invariant.
  const group = eventGroup.length > 0 ? eventGroup : [kotg];

  // Earliest start / latest end across the group — date only, since
  // the time component on the Sheet is unreliable (Magnet-side bug).
  // normalizeSheetDate returns YYYY-MM-DD, which lexically sorts as
  // calendar order, so we don't need a Date round-trip.
  const normalizedStarts = group
    .map((b) => normalizeSheetDate(b.booking.StartDate))
    .filter((d): d is string => Boolean(d));
  const normalizedEnds = group
    .map((b) => normalizeSheetDate(b.booking.EndDate))
    .filter((d): d is string => Boolean(d));
  const earliestStart = normalizedStarts.length
    ? normalizedStarts.sort()[0]
    : null;
  const latestEnd = normalizedEnds.length
    ? normalizedEnds.sort().reverse()[0]
    : null;

  // Every day of the event (first start → last end), one roster box each.
  // Capped at 92 days so a mistyped Sheet date can't render hundreds of
  // boxes. A missing end means a single-day event; no start means TBC.
  const eventDates: string[] = [];
  if (earliestStart) {
    const last = latestEnd && latestEnd >= earliestStart ? latestEnd : earliestStart;
    for (let d = earliestStart; d <= last && eventDates.length < 92; d = addOneDayISO(d)) {
      eventDates.push(d);
    }
  }

  // Event name: prefer the joined Events-tab EventName; fall back to
  // the service/package title so legacy rows without an EventID still
  // show a readable heading. kotg.event is null when the booking has
  // no EventID OR the id doesn't resolve to any Events row.
  const eventName = kotg.event?.EventName?.trim() || kotgDisplayTitle(kotg);

  // Total price across every ACTIVE row in the group — explicit
  // filter rather than reusing `group` because the targeted-row
  // fallback above can slip a non-Active booking in. Price in the
  // Sheet is a hand-typed string ("4400", "4,400", "BND 4400"), so
  // we strip anything that isn't a digit, dot, or minus before
  // Number.parseFloat. Invalid / blank → 0, which keeps the sum
  // meaningful even when some rows have no price filled in.
  const totalActivePrice = group
    .filter(
      (b) => b.booking.Status.trim().toLowerCase() === "active",
    )
    .reduce((sum, b) => {
      const n = Number.parseFloat(
        (b.booking.Price ?? "").replace(/[^\d.-]/g, ""),
      );
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);

  // Evently data is stored once per event (Magnet EventID), shared by
  // every booking row of the event.
  const eventKey = eventKeyOf(kotg);
  const shadow = getOrCreateShadowEvent(eventKey);
  const row = projectKotgBookingRow(kotg);
  const showBudget = canViewBudget(user);
  const budget = sumShadowBudget(shadow);
  const status = mapKotgBookingToEventStatus(
    kotg.booking.Status,
    shadow.eventlyStatus,
    kotg.booking.EndDate,
    shadow.approval?.approved === true,
  );

  // Manager approval lock: every input and write endpoint on the event is
  // locked for every role (Super Admin included) until a Manager revokes.
  const locked = shadow.approval?.approved === true;
  // Edit mode = Admin / Super Admin on an unlocked event. Viewer and
  // Manager always get View mode.
  const editMode = canEditEvent(user) && !locked;
  const showApproval = canApproveEvent(user);
  const allDepartments = rosterDepartmentNames();

  // Flat cross-dept roster for the HR editor — every slot from every
  // dept, with the staff user resolved server-side so the client can
  // filter for OT eligibility (dept must be IT/Technical) without a
  // second round-trip. Rows with no resolved user still appear (name
  // shown as em-dash) so HR can see the shift exists.
  const allUsers = getAllUsers();
  const usersById = new Map(allUsers.map((u) => [u.id, u]));
  const flatRoster: FlatRosterRow[] = [];
  for (const deptKey of allDepartments) {
    const block = shadow.rosterByDept[deptKey];
    if (!block) continue;
    for (const slot of block.slots) {
      const staff = slot.staffUserId ? usersById.get(slot.staffUserId) : undefined;
      flatRoster.push({
        slotId: slot.id,
        deptKey,
        deptLabel: deptKey,
        staffUserId: slot.staffUserId ?? "",
        staffName: staff?.fullName ?? (slot.staffUserId || ""),
        staffDept: staff?.department ?? "",
        date: slot.date,
        start: slot.start,
        end: slot.end,
      });
    }
  }
  // Sort by date then start time — HR reads chronologically.
  flatRoster.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    return a.start.localeCompare(b.start);
  });

  // Inventory checklist — global catalog + this booking's per-item ticks.
  // Strict per-dept: users see only the sections for depts they lead
  // (via roster), are assigned to (via INVENTORY_ADMIN), or match their
  // admin-role home (SALES_ADMIN → SALES, etc., view-only). The
  // inventory card is hidden entirely from users with no accessible
  // depts.
  const canSeeInventory = canViewAnyInventoryDept(user);
  const inventorySections = visibleInventoryDeptsForUser(user).map((dept) => ({
    dept,
    canEdit: !locked && canEditInventoryDept(user, dept),
  }));
  const inventoryVisible = new Set(inventorySections.map((s) => s.dept));
  const inventoryItems = canSeeInventory
    ? listCatalogItems().filter((item) => inventoryVisible.has(item.dept))
    : [];
  const inventoryRecord = getEventInventory(eventKey);

  return (
    <div className="space-y-8">
      <div>
        <Button asChild variant="ghost" size="sm" className="gap-1 -ml-3">
          <Link href="/events">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to events
          </Link>
        </Button>
      </div>

      <PageHeader
        eyebrow={kotg.booking.QuotationNumber || bookingId}
        title={eventName}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {row.isLive && <OnAirPill />}
            <StatusBadge status={status} />
            <span className="rounded-md border px-2 py-0.5 text-[0.65rem] font-mono uppercase tracking-widest text-muted-foreground">
              {editMode ? "Edit mode" : "View mode"}
            </span>
            {showApproval && (
              <ApprovalButton
                bookingId={bookingId}
                approved={locked}
                eventName={eventName}
                variant="page"
              />
            )}
          </div>
        }
      />

      {locked && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/[0.06] p-4 text-sm">
          <LockKeyhole className="h-4 w-4 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          <div>
            <div className="font-medium">Approved — locked for editing</div>
            <div className="text-xs text-muted-foreground">
              {shadow.approval?.updatedByName
                ? "Approved by " + shadow.approval.updatedByName + " on " + new Date(shadow.approval.updatedAt).toLocaleString("en-GB") + ". "
                : ""}
              All fields are read-only for every role until a Manager revokes the approval.
            </div>
          </div>
        </div>
      )}

      {/* Evently workflow banner hides once the booking is Confirmed —
          from that point on the page shows the unified "Who's working"
          roster instead of the workflow tracker. */}
      {shadow.eventlyStatus !== "PUBLISHED" && (
        <Card className="border-accent/30 bg-accent/[0.04]">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardList className="h-4 w-4 text-accent" />
              Evently workflow
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-sm">
              <span className="font-medium">{EVENTLY_STATUS_LABEL[shadow.eventlyStatus]}</span>
              {shadow.activeNotifiedAt && (
                <span className="text-muted-foreground text-xs ml-2">
                  (all-hands notified{" "}
                  {new Date(shadow.activeNotifiedAt).toLocaleString("en-GB")})
                </span>
              )}
            </div>
            <DeptCompletionGrid shadow={shadow} departments={allDepartments} />
          </CardContent>
        </Card>
      )}

      {/* Quick facts — date-only (Sheet time component is unreliable;
          see normalizeSheetDate / eventGroup compute above). Start and
          End span the full group when multiple bookings share this
          EventID. Venue and Client come from the representative row
          the URL targets. */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <QuickFact
          icon={CalendarClock}
          label="Start"
          value={earliestStart ? formatDate(earliestStart) : "TBC"}
        />
        <QuickFact
          icon={CalendarClock}
          label="End"
          value={latestEnd ? formatDate(latestEnd) : "TBC"}
        />
        <QuickFact
          icon={MapPin}
          label="Venue"
          value={kotg.booking.LocationDetails || "TBC"}
        />
        <QuickFact
          icon={Building2}
          label="Client"
          value={kotgOrganizerLabel(kotg)}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Booking details from the Sheet */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Info className="h-4 w-4 text-accent" />
              Booking details
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Services — one row per booking in this EventID group.
                Replaces the old single-row Service + Sheet-notes
                combination. Notes column carries the per-booking
                shift text Sales keeps in ServiceBookings.Notes
                (e.g. "9am - 4pm / 2pm - 9:30pm"), which is why the
                standalone Sheet-notes row below was removed — same
                data, shown per row. */}
            <div className="space-y-2">
              <div className="callsign">Services</div>
              <div className="rounded-lg border overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[40%]">Service Type</TableHead>
                      <TableHead>Notes</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {group.map((b) => (
                      <TableRow key={b.booking.BookingID}>
                        <TableCell className="font-medium align-top">
                          {b.booking.ServiceName || "—"}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground align-top whitespace-pre-wrap">
                          {b.booking.Notes?.trim() || "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
            {kotg.customPackage && (
              <>
                <InfoRow label="Custom package" value={kotg.customPackage.PackageName} />
                {showBudget && (
                  <InfoRow
                    label="Package final price"
                    value={
                      kotg.customPackage.FinalPrice ||
                      kotg.customPackage.ComputedTotal ||
                      "—"
                    }
                  />
                )}
              </>
            )}
            {showBudget && !kotg.customPackage && (
              <InfoRow
                label={group.length > 1 ? "Total price (Active rows)" : "Booking price"}
                value={
                  totalActivePrice > 0
                    ? formatBND(totalActivePrice)
                    : kotg.booking.Price || "—"
                }
              />
            )}
            <InfoRow label="Quantity" value={kotg.booking.Quantity} />
            <InfoRow label="Days of week" value={kotg.booking.DaysOfWeek} />
            <InfoRow label="Booking status (Sheet)" value={kotg.booking.Status} />
            <InfoRow
              label="Confirmation"
              value={kotg.booking.ConfirmationStatus}
            />
          </CardContent>
        </Card>

        {/* Client contact block */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <UserIcon className="h-4 w-4 text-accent" />
              Client &amp; contact
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {kotg.client ? (
              <>
                <InfoRow label="Company" value={kotg.client.CompanyName} />
                <InfoRow label="Client name" value={kotg.client.ClientName} />
                <InfoRow label="Industry" value={kotg.client.Industry} />
                <InfoRow label="Contact person (client)" value={kotg.client.ContactPerson} />
                <InfoRow label="Email" value={kotg.client.Email} />
                <InfoRow label="Phone" value={kotg.client.Phone} />
              </>
            ) : (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-400">
                Unmatched client — ClientID {kotg.booking.ClientID || "(blank)"}{" "}
                from the booking wasn't found in the Clients sheet.
              </div>
            )}
            <div className="pt-2 border-t space-y-2">
              <div className="callsign">Booking contact (from ServiceBookings)</div>
              <div className="flex items-center gap-2 text-sm">
                <UserIcon className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{kotg.booking.ContactPersonName || "—"}</span>
              </div>
              <div className="flex items-center gap-2 text-sm font-mono">
                <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{kotg.booking.ContactPersonEmail || "—"}</span>
              </div>
              {kotg.booking.AgentEmail && (
                <div className="text-xs text-muted-foreground">
                  Sales agent: {kotg.booking.AgentEmail}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Budget summary — HR OT/meal + Finance-owned other lines from
          the shadow record. Empty state until the editors are wired. */}
      {showBudget && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-accent" />
              Evently budget summary
            </CardTitle>
          </CardHeader>
          <CardContent>
            {/* Only meal allowance is captured digitally now — HR
                writes OT by hand, and the Finance "other" block was
                removed from the Evently workflow entirely. */}
            <BudgetStat
              label="Meal allowance (HR)"
              value={formatBND(budget.mealAllowanceBND)}
            />
          </CardContent>
        </Card>
      )}

      {/* Roster surface — two mutually exclusive shapes:
            • Pre-confirmation (eventlyStatus !== PUBLISHED): per-dept
              cards, gated by canEditDept, driving the workflow forward.
            • Confirmed (eventlyStatus === PUBLISHED): one unified
              "Who's working" table, editable by any Manager / HR /
              Super Admin for last-minute changes. The per-dept
              breakdown, the workflow banner and the HR editor all
              step aside so the confirmed-event view stays clean. */}
      {shadow.eventlyStatus === "PUBLISHED" ? (
        (() => {
          const visible = visibleDeptKeysForShadow(user);
          return (
            <ConfirmedRosterEditor
              bookingId={bookingId}
              rosterByDept={shadow.rosterByDept}
              departments={visible}
              editableDepts={locked ? [] : visible.filter((d) => canEditDept(user, d))}
            />
          );
        })()
      ) : (
        (() => {
          const visibleDepts = visibleDeptKeysForShadow(user, shadow.eventlyStatus);
          if (visibleDepts.length === 0) return null;
          return (
            <div className="space-y-4">
              <h2 className="text-lg font-semibold">Department rosters</h2>
              <div className="grid gap-4 lg:grid-cols-2">
                {visibleDepts.map((deptKey) => {
                  const initial =
                    shadow.rosterByDept[deptKey] ?? {
                      status: "DRAFT" as const,
                      completed: false,
                      slots: [],
                      staff: [],
                    };
                  const editable = !locked && canEditDept(user, deptKey, shadow.eventlyStatus);
                  return (
                    <DeptRosterEditor
                      key={deptKey}
                      bookingId={bookingId}
                      deptKey={deptKey}
                      initial={initial}
                      dates={eventDates}
                      readOnly={!editable}
                    />
                  );
                })}
              </div>
            </div>
          );
        })()
      )}

      {/* HR block editor — appears once HR_UNLOCKED and up until HR
          marks complete (workflow → PUBLISHED, "Confirmed Event").
          Post-confirmation the roster becomes the primary surface via
          ConfirmedRosterEditor above; the HR block is put away. */}
      {shadow.eventlyStatus === "HR_UNLOCKED" &&
        canViewBudget(user) &&
        canSeeHrBlock(user) && (
          <HrEditor
            bookingId={bookingId}
            bundleInfo={{
              displayTitle: kotgDisplayTitle(kotg),
              clientName: kotgOrganizerLabel(kotg),
              venue: kotg.booking.LocationDetails || "TBC",
            }}
            roster={flatRoster}
            initialMealTicks={shadow.hr.mealTicks}
            initialOvertime={shadow.hr.overtime}
            completed={shadow.hr.completed}
            readOnly={locked || !canEditHr(user, shadow.eventlyStatus)}
            otReadOnly={locked || !canEditHrOvertime(user, shadow.eventlyStatus)}
            viewerDiagnostic={{
              role: user.role,
              secondaryRole: user.secondaryRole,
              eventlyStatus: shadow.eventlyStatus,
              isSuperAdmin: isSuperAdmin(user),
              isHr: user.department === OWNER_DEPARTMENT.HR,
            }}
          />
        )}

      {/* Finance block editor removed per HR/GM decision — the workflow
          now goes Manager rosters → HR → PUBLISHED. Other-cost tracking
          (equipment / production / marketing) lives outside Evently. The
          shadow.finance field is kept in the type contract so existing
          in-memory records survive round-trips. */}

      {/* Program flow — read-only. Editor lands with the roster editor
          work order; for now this just displays whatever's been saved. */}
      {shadow.programFlow.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Coins className="h-4 w-4 text-accent" />
              Program flow
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-2">
              {[...shadow.programFlow]
                .sort((a, b) => a.time.localeCompare(b.time))
                .map((step) => (
                  <li
                    key={step.id}
                    className="flex items-start gap-3 rounded-lg border p-3"
                  >
                    <div className="font-mono text-sm shrink-0">{step.time}</div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-sm font-medium">{step.activity}</div>
                      <div className="text-xs text-muted-foreground">
                        Owner: {step.owner}
                      </div>
                      {step.notes && (
                        <div className="text-xs text-muted-foreground">
                          {step.notes}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
            </ol>
          </CardContent>
        </Card>
      )}

      {/* Inventory checklist — global catalog per department, per-event
          ticks (Required / Quantity / Prepared / Warehouse). Read-only
          for everyone except the dept-scoped Inventory Admin and Super
          Admin (see lib/inventory-permissions.ts). Includes CSV + PDF
          export buttons in its header. */}
      {canSeeInventory && (
        <EventInventoryView
          bookingId={bookingId}
          displayTitle={kotgDisplayTitle(kotg)}
          clientName={kotgOrganizerLabel(kotg)}
          venue={kotg.booking.LocationDetails || undefined}
          // Whole-event range (every booking row sharing the EventID), as
          // YYYY-MM-DD — the format <input type="date"> needs.
          startDate={earliestStart ?? undefined}
          endDate={latestEnd ?? earliestStart ?? undefined}
          // Resolve the EventStatus enum to a human label (e.g.
          // "Confirmed Event" for PUBLISHED) using the canonical
          // EVENT_STATUSES table. Falls back to the raw enum value for
          // any unseen status — defensive, shouldn't fire in practice.
          statusLabel={
            EVENT_STATUSES.find((s) => s.value === row.status)?.label ?? row.status
          }
          initialInventoryDates={
            shadow.inventoryDates
              ? {
                  start: normalizeSheetDate(shadow.inventoryDates.start) ?? undefined,
                  end: normalizeSheetDate(shadow.inventoryDates.end) ?? undefined,
                }
              : undefined
          }
          items={inventoryItems}
          initialTicks={inventoryRecord.ticks}
          sections={inventorySections}
          locked={locked}
        />
      )}

      {/* Authority Approval — Sales-only. Gated here so the section
          doesn't render at all for non-Sales viewers (the API also
          enforces the same gate). Everyone else never sees this card. */}
      {canSeeSalesBlocks(user) && (
        // fieldset disables every native input + button inside when the
        // viewer can't edit (Manager / Viewer / other-dept Admin) or the
        // event is approved.
        <fieldset
          disabled={locked || !canEditSalesBlocks(user)}
          className="contents"
        >
          <AuthorityApprovalEditor
            bookingId={bookingId}
            initial={shadow.authorityApproval ?? EMPTY_AUTHORITY_APPROVAL}
          />
        </fieldset>
      )}

      {/* Optional Games — Sales edits, everyone else sees the saved
          selection read-only. Hidden entirely from non-Sales viewers
          when nothing is saved to avoid an empty card for a Sales-only
          feature. */}
      {(() => {
        const games = shadow.games ?? EMPTY_GAMES_SELECTION;
        if (!canSeeSalesBlocks(user)) return null;
        const canEditGames = !locked && canEditSalesBlocks(user);
        if (!canEditGames && games.selectedGames.length === 0) return null;
        return (
          <GamesSelectionEditor
            bookingId={bookingId}
            initial={games}
            canEdit={canEditGames}
          />
        );
      })()}

      {showApproval && (
        <div className="flex items-center justify-end gap-3 border-t pt-4">
          <span className="text-xs text-muted-foreground">
            {locked ? "This event is approved and locked." : "Reviewed everything above?"}
          </span>
          <ApprovalButton
            bookingId={bookingId}
            approved={locked}
            eventName={eventName}
            variant="page"
          />
        </div>
      )}
    </div>
  );
}

/** Grid of dept-completion chips + HR chip. Finance chip removed —
 *  Finance is no longer part of the Evently workflow (other-cost tracking
 *  lives outside Evently now). */
function DeptCompletionGrid({
  shadow,
  departments,
}: {
  shadow: import("@/lib/shadow-events-types").ShadowEventRecord;
  departments: string[];
}) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
      {departments.map((k) => {
        const dept = shadow.rosterByDept[k];
        // "Done" requires BOTH completed=true AND actual slots in the
        // roster — same invariant computeEventlyStatus enforces. A
        // stale/legacy record where a Manager marked complete and then
        // deleted every slot shouldn't show a ✓ for that dept just
        // because the flag persisted; the server now downgrades those on
        // next save but existing data still needs this guard here too.
        const hasShifts = !!dept && dept.slots.length > 0;
        const completed = dept?.completed === true && hasShifts;
        const started =
          !!dept && (hasShifts || dept.staff.length > 0);
        return (
          <CompletionChip
            key={k}
            label={k}
            state={completed ? "done" : started ? "in-progress" : "not-started"}
          />
        );
      })}
      <CompletionChip
        label="HR (meals)"
        state={
          shadow.hr.completed
            ? "done"
            : shadow.eventlyStatus === "HR_UNLOCKED" ||
              shadow.eventlyStatus === "FINANCE_UNLOCKED" ||
              shadow.eventlyStatus === "PUBLISHED"
            ? "in-progress"
            : "locked"
        }
      />
    </div>
  );
}

function CompletionChip({
  label,
  state,
}: {
  label: string;
  state: "not-started" | "in-progress" | "done" | "locked";
}) {
  const cls =
    state === "done"
      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
      : state === "in-progress"
      ? "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"
      : state === "locked"
      ? "bg-muted text-muted-foreground border-border"
      : "bg-secondary text-foreground/70 border-border";
  const icon = state === "done" ? "✓" : state === "in-progress" ? "…" : state === "locked" ? "🔒" : "○";
  return (
    <div
      className={`rounded-md border px-2.5 py-1.5 text-xs flex items-center gap-2 ${cls}`}
    >
      <span className="font-mono">{icon}</span>
      <span className="truncate">{label}</span>
    </div>
  );
}

function QuickFact({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl border bg-card p-4 space-y-2">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Icon className="h-3.5 w-3.5" />
        <span className="callsign">{label}</span>
      </div>
      <div className="text-sm font-medium truncate">{value || "—"}</div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value?: string }) {
  return (
    <div className="space-y-1">
      <div className="callsign">{label}</div>
      <div className="text-sm leading-relaxed">
        {value || <span className="text-muted-foreground">—</span>}
      </div>
    </div>
  );
}

function BudgetStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <div className="callsign">{label}</div>
      <div className="text-lg font-mono font-semibold text-foreground">{value}</div>
    </div>
  );
}
