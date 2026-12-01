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
  canEditEvent,
  canSubmitForApproval,
  canViewBudget,
  canWriteDepartment,
  isSuperAdmin,
  ruleRoleOf,
} from "@/lib/permissions";
import {
  allDeptRostersDone,
  APPROVAL_STAGE_LABEL,
  deptItemsResolved,
  isDeptRosterDone,
  pendingResolveDepts,
  isFullyLocked,
  isWritableUnderApproval,
  resolveItemOptions,
  stageOf,
  unresolvedItems,
} from "@/lib/approval";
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
import {
  ProvideApprovalButton,
  ResolveItemsPanel,
  RevokeApprovalButton,
  SubmitForApprovalButton,
} from "@/components/events/approval-workflow";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatBND, formatDate } from "@/lib/utils";
import { PrintReportHeader } from "@/components/reports/print-report-header";
import { PrintButton } from "@/components/shared/print-button";
import { AutoPrint } from "@/components/shared/auto-print";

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
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ print?: string }>;
}) {
  const { user } = await requireSession();
  const { id: bookingId } = await params;
  const autoPrint = (await searchParams)?.print === "1";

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
    stageOf(shadow.approvalWorkflow),
  );

  // Two-stage approval workflow (lib/approval.ts). Submitted / partially /
  // fully approved: every input is locked for every role (Super Admin
  // included). Pending Resolve: only the items an approver sent back are
  // unlocked, for their department.
  const workflow = shadow.approvalWorkflow;
  const approvalStage = stageOf(workflow);
  const locked = isFullyLocked(workflow);
  const rosterWritable = (dept: string) => isWritableUnderApproval(workflow, { kind: "roster", dept });
  const inventoryWritable = (dept: string) => isWritableUnderApproval(workflow, { kind: "inventory", dept });
  const otherWritable = isWritableUnderApproval(workflow, { kind: "other" });
  const budgetWritable = isWritableUnderApproval(workflow, { kind: "budget" });
  const toResolve = unresolvedItems(workflow);
  const budgetResolve = toResolve.some((i) => i.key === "budget");
  // Edit mode = Admin / Super Admin on an event that isn't locked. Viewer
  // and the approvers always get View mode.
  const editMode = canEditEvent(user) && !locked;
  const allDepartments = rosterDepartmentNames();
  const allDeptsGreen = allDeptRostersDone(shadow.rosterByDept, allDepartments);

  // Approval controls. "Provide Approval" goes to whichever approver's turn
  // it is; "Submit for approval" to Sales Admin / Super Admin once every
  // department card is green (and, after a rejection, every item resolved).
  const myRole = ruleRoleOf(user);
  const approverTurn =
    (approvalStage === "PENDING_FIRST" && myRole === "FIRST_APPROVER") ||
    (approvalStage === "PARTIALLY_APPROVED" && myRole === "SECOND_APPROVER");
  const canRevoke =
    approvalStage === "FULLY_APPROVED" &&
    (myRole === "FIRST_APPROVER" || myRole === "SECOND_APPROVER");
  const showSubmit =
    canSubmitForApproval(user) &&
    allDeptsGreen &&
    approvalStage === "DRAFT";
  // Pending Resolve: departments still to submit their part (cards stay red
  // until they do), and the ones this viewer can submit for.
  const waitingDepts = pendingResolveDepts(workflow);
  const deptSubmissions = waitingDepts
    .filter((d) => canWriteDepartment(user, d))
    .map((d) => {
      const rosterDone = isDeptRosterDone(shadow.rosterByDept[d]);
      const itemsResolved = deptItemsResolved(workflow, d);
      return { department: d, rosterDone, itemsResolved, ready: rosterDone && itemsResolved };
    });
  const approvalControls =
    approverTurn || canRevoke ? (
      <>
        {approverTurn && (
          <ProvideApprovalButton
            bookingId={bookingId}
            eventName={eventName}
            stageLabel={approvalStage === "PENDING_FIRST" ? "First approval" : "Second approval"}
            resolveOptions={resolveItemOptions(allDepartments)}
          />
        )}
        {canRevoke && <RevokeApprovalButton bookingId={bookingId} eventName={eventName} />}
      </>
    ) : null;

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
    canEdit: inventoryWritable(dept) && canEditInventoryDept(user, dept),
  }));
  const inventoryVisible = new Set(inventorySections.map((s) => s.dept));
  const inventoryItems = canSeeInventory
    ? listCatalogItems().filter((item) => inventoryVisible.has(item.dept))
    : [];
  const inventoryRecord = getEventInventory(eventKey);

  return (
    <div className="print-event space-y-8 print:space-y-5">
      {autoPrint && <AutoPrint />}
      <PrintReportHeader
        eyebrow={"Event sheet · " + (kotg.booking.QuotationNumber || bookingId)}
        title={eventName}
        facts={[
          EVENT_STATUSES.find((s) => s.value === status)?.label ?? status,
          (earliestStart ? formatDate(earliestStart) : "TBC") +
            (latestEnd && latestEnd !== earliestStart ? " \u2192 " + formatDate(latestEnd) : ""),
          "Venue: " + (kotg.booking.LocationDetails || "TBC"),
          "Client: " + kotgOrganizerLabel(kotg),
        ]}
      />

      <div className="print:hidden">
        <Button asChild variant="ghost" size="sm" className="gap-1 -ml-3">
          <Link href="/events">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to events
          </Link>
        </Button>
      </div>

      <div className="print:hidden">
      <PageHeader
        eyebrow={kotg.booking.QuotationNumber || bookingId}
        title={eventName}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <PrintButton />
            {row.isLive && <OnAirPill />}
            <StatusBadge status={status} />
            <span className="rounded-md border px-2 py-0.5 text-[0.65rem] font-mono uppercase tracking-widest text-muted-foreground">
              {editMode ? "Edit mode" : "View mode"}
            </span>
            {approvalControls}
          </div>
        }
      />
      </div>

      {locked && workflow && (
        <div
          className={
            "flex items-start gap-3 rounded-xl border p-4 text-sm " +
            (approvalStage === "FULLY_APPROVED"
              ? "border-emerald-500/40 bg-emerald-500/[0.06]"
              : "border-amber-500/40 bg-amber-500/[0.06]")
          }
        >
          <LockKeyhole
            className={
              "h-4 w-4 mt-0.5 " +
              (approvalStage === "FULLY_APPROVED"
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-amber-600 dark:text-amber-400")
            }
          />
          <div>
            <div className="font-medium">{APPROVAL_STAGE_LABEL[approvalStage]} — locked for editing</div>
            <div className="text-xs text-muted-foreground">
              {workflow.submitted &&
                "Submitted by " + workflow.submitted.name + " on " + new Date(workflow.submitted.at).toLocaleString("en-GB") + ". "}
              {approvalStage !== "PENDING_FIRST" && workflow.firstApproval &&
                "First approval: " + workflow.firstApproval.name + " on " + new Date(workflow.firstApproval.at).toLocaleString("en-GB") + ". "}
              {approvalStage === "FULLY_APPROVED" && workflow.secondApproval &&
                "Second approval: " + workflow.secondApproval.name + " on " + new Date(workflow.secondApproval.at).toLocaleString("en-GB") + ". "}
              {approvalStage === "PENDING_FIRST" && "Waiting for the First Approver. "}
              {approvalStage === "PARTIALLY_APPROVED" && "Waiting for the Second Approver. "}
              All fields are read-only for every role.
            </div>
          </div>
        </div>
      )}

      {approvalStage === "PENDING_RESOLVE" && workflow?.rejection && (
        <ResolveItemsPanel
          bookingId={bookingId}
          rejection={workflow.rejection}
          resolvableKeys={workflow.rejection.items
            .filter((i) => !i.resolved && canWriteDepartment(user, i.department))
            .map((i) => i.key)}
          deptSubmissions={deptSubmissions}
        />
      )}

      {/* Evently workflow: department cards + approval status. Stays
          visible through approval (the Submit button lives here). */}
      <Card className="border-accent/30 bg-accent/[0.04]">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardList className="h-4 w-4 text-accent" />
              Evently workflow
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-sm">
              <span className="font-medium">
                {approvalStage === "DRAFT"
                  ? EVENTLY_STATUS_LABEL[shadow.eventlyStatus]
                  : APPROVAL_STAGE_LABEL[approvalStage]}
              </span>
              {shadow.activeNotifiedAt && (
                <span className="text-muted-foreground text-xs ml-2">
                  (all-hands notified{" "}
                  {new Date(shadow.activeNotifiedAt).toLocaleString("en-GB")})
                </span>
              )}
            </div>
            <DeptCompletionGrid
              shadow={shadow}
              departments={allDepartments}
              resolveDepts={new Set(waitingDepts)}
            />
            {showSubmit && (
              <div className="flex justify-end pt-1">
                <SubmitForApprovalButton bookingId={bookingId} eventName={eventName} />
              </div>
            )}
          </CardContent>
        </Card>

      {/* Quick facts — date-only (Sheet time component is unreliable;
          see normalizeSheetDate / eventGroup compute above). Start and
          End span the full group when multiple bookings share this
          EventID. Venue and Client come from the representative row
          the URL targets. */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4">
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

      <div className="grid gap-6 lg:grid-cols-2 print:grid-cols-2 print:gap-4">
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

      {/* Department rosters — one card per department, always the same
          form (the old post-confirmation "Who's working" table was
          removed so departments resolving a rejected roster get their
          usual editor). Editing is gated by department rules and the
          approval workflow (rosterWritable). */}
      {(() => {
          const visibleDepts = visibleDeptKeysForShadow(user, shadow.eventlyStatus);
          if (visibleDepts.length === 0) return null;
          return (
            <div className="space-y-4">
              <h2 className="text-lg font-semibold">Department rosters</h2>
              <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-1">
                {visibleDepts.map((deptKey) => {
                  const initial =
                    shadow.rosterByDept[deptKey] ?? {
                      status: "DRAFT" as const,
                      completed: false,
                      slots: [],
                      staff: [],
                    };
                  const editable = rosterWritable(deptKey) && canEditDept(user, deptKey, shadow.eventlyStatus);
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
        })()}

      {/* HR block editor — appears once HR_UNLOCKED and up until HR
          marks complete (workflow → PUBLISHED), and again whenever an
          approver sends Budget Summary back to resolve. */}
      {(shadow.eventlyStatus === "HR_UNLOCKED" || budgetResolve) &&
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
            readOnly={!budgetWritable || !canEditHr(user, shadow.eventlyStatus, budgetResolve)}
            otReadOnly={!budgetWritable || !canEditHrOvertime(user, shadow.eventlyStatus, budgetResolve)}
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
          dates={eventDates}
          statusLabel={
            EVENT_STATUSES.find((s) => s.value === row.status)?.label ?? row.status
          }
          items={inventoryItems}
          initialApplyAllDatesByDept={inventoryRecord.applyAllDatesByDept}
          initialTicks={inventoryRecord.ticks}
          initialTicksByDate={inventoryRecord.ticksByDate}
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
          disabled={!otherWritable || !canEditSalesBlocks(user)}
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
        const canEditGames = otherWritable && canEditSalesBlocks(user);
        if (!canEditGames && games.selectedGames.length === 0) return null;
        return (
          <GamesSelectionEditor
            bookingId={bookingId}
            initial={games}
            canEdit={canEditGames}
          />
        );
      })()}

      {approvalControls && (
        <div className="flex items-center justify-end gap-3 border-t pt-4 print:hidden">
          <span className="text-xs text-muted-foreground">
            {approverTurn ? "Reviewed everything above?" : "This event is fully approved and locked."}
          </span>
          {approvalControls}
        </div>
      )}
    </div>
  );
}

/** Grid of department roster-completion chips (one per department). The
 *  HR (meals) chip was removed from this grid. Finance chip removed —
 *  Finance is no longer part of the Evently workflow (other-cost tracking
 *  lives outside Evently now). */
function DeptCompletionGrid({
  shadow,
  departments,
  resolveDepts,
}: {
  shadow: import("@/lib/shadow-events-types").ShadowEventRecord;
  departments: string[];
  /** Departments with unresolved "Items to resolve" (Pending Resolve) —
   *  shown red, never green, until their items are marked resolved. */
  resolveDepts: Set<string>;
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
            state={
              resolveDepts.has(k)
                ? "resolve"
                : completed
                  ? "done"
                  : started
                    ? "in-progress"
                    : "not-started"
            }
          />
        );
      })}
    </div>
  );
}

function CompletionChip({
  label,
  state,
}: {
  label: string;
  state: "not-started" | "in-progress" | "done" | "locked" | "resolve";
}) {
  const cls =
    state === "resolve"
      ? "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/40"
      : state === "done"
      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
      : state === "in-progress"
      ? "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"
      : state === "locked"
      ? "bg-muted text-muted-foreground border-border"
      : "bg-secondary text-foreground/70 border-border";
  const icon = state === "resolve" ? "!" : state === "done" ? "✓" : state === "in-progress" ? "…" : state === "locked" ? "🔒" : "○";
  return (
    <div
      className={`rounded-md border px-2.5 py-1.5 text-xs flex items-center gap-2 ${cls}`}
    >
      <span className="font-mono">{icon}</span>
      <span className="truncate">{label}</span>
      {state === "resolve" && <span className="ml-auto shrink-0 text-[0.65rem]">To resolve</span>}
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
    <div className="rounded-xl border bg-card p-4 space-y-2 print:border-t-4 print:border-t-[#2f6fe4] print:bg-[#2f6fe4]/[0.05] print:p-3">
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
