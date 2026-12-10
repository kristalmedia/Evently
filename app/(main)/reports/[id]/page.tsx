import { notFound, redirect } from "next/navigation";
import {
  Boxes,
  CalendarDays,
  ClipboardCheck,
  DollarSign,
  Info,
  MapPin,
  Building2,
  Users as UsersIcon,
  User as UserIcon,
} from "lucide-react";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { buildEventReport, type EventReport } from "@/lib/event-report";
import { PrintReportHeader } from "@/components/reports/print-report-header";
import { EventReportToolbar } from "@/components/reports/event-report-toolbar";
import { AutoPrint } from "@/components/shared/auto-print";

/** Read-only report for one event: overview, booking, client, budget,
 *  every visible department's roster and inventory as tables. The toolbar
 *  (Download / Print) never prints; `?print=1` opens the print dialog on
 *  load (used by the Print button on the Reports list). */
export default async function EventReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ print?: string }>;
}) {
  const { user } = await requireSession();
  if (!can(user, "reports.view")) redirect("/dashboard");
  const { id } = await params;
  const autoPrint = (await searchParams)?.print === "1";

  const report = await buildEventReport(user, decodeURIComponent(id));
  if (!report) notFound();

  const shifts = report.rosters.reduce((n, r) => n + r.rows.length, 0);
  const items = report.inventory.reduce(
    (n, d) => n + d.listings.reduce((m, l) => m + l.rows.length, 0),
    0,
  );

  return (
    <div className="event-report">
      {autoPrint && <AutoPrint />}
      <EventReportToolbar report={report} />

      <article className="mx-auto max-w-5xl space-y-8 print:max-w-none print:space-y-5">
        <PrintReportHeader
          screen
          eyebrow={"Event report · " + (report.refNos.join(", ") || report.bookingId)}
          title={report.eventName}
          facts={[
            report.statusLabel,
            report.approvalLabel && report.approvalLabel !== report.statusLabel && report.approvalLabel,
            report.startDate === report.endDate
              ? report.startDate
              : report.startDate + " → " + report.endDate,
            report.dayCount > 1 && report.dayCount + " days",
          ]}
        />

        {/* Key facts */}
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4 print:grid-cols-4">
          <Fact icon={CalendarDays} label="Dates" value={report.startDate === report.endDate ? report.startDate : `${report.startDate} – ${report.endDate}`} />
          <Fact icon={MapPin} label="Venue" value={report.venue} />
          <Fact icon={Building2} label="Client" value={report.client} />
          <Fact icon={UsersIcon} label="Rostered shifts" value={String(shifts)} />
        </div>

        {report.approvalTrail.length > 0 && (
          <Section icon={ClipboardCheck} title="Approval">
            <ReportTable
              head={["Step", "By", "When"]}
              rows={report.approvalTrail.map((a) => [a.label, a.name, new Date(a.at).toLocaleString("en-GB")])}
            />
          </Section>
        )}

        <Section icon={Info} title="Services">
          <ReportTable
            head={["Service", "Notes"]}
            rows={report.services.map((s) => [s.service, s.notes])}
            wrap
          />
        </Section>

        <div className="grid gap-6 lg:grid-cols-2 print:grid-cols-2 print:gap-4">
          <Section icon={Info} title="Booking details">
            <Pairs rows={report.booking} />
          </Section>
          <Section icon={UserIcon} title="Client & contact">
            <Pairs rows={report.contact} />
          </Section>
        </div>

        {report.budget && (
          <Section icon={DollarSign} title="Budget summary">
            <div className="grid gap-3 grid-cols-1 sm:grid-cols-3 print:grid-cols-3">
              {report.budget.map((b) => (
                <div key={b.label} className="rounded-lg border bg-card p-3 print:break-inside-avoid">
                  <div className="callsign">{b.label}</div>
                  <div className="mt-1 font-mono text-lg font-semibold">{b.value}</div>
                </div>
              ))}
            </div>
          </Section>
        )}

        <Section icon={UsersIcon} title="Department rosters" count={`${shifts} shift${shifts === 1 ? "" : "s"}`}>
          {report.rosters.length === 0 ? (
            <Empty>No departments to show.</Empty>
          ) : (
            <div className="space-y-5">
              {report.rosters.map((r) => (
                <div key={r.dept} className="space-y-2 print:break-inside-avoid">
                  <SubHeading
                    title={r.dept}
                    badge={r.state}
                    tone={r.state === "Completed" ? "green" : r.state === "Draft" ? "amber" : "muted"}
                    note={r.completedAt ? "Completed " + new Date(r.completedAt).toLocaleString("en-GB") : undefined}
                  />
                  {r.rows.length === 0 ? (
                    <Empty>No shifts rostered.</Empty>
                  ) : (
                    <ReportTable
                      head={["Date", "Shift", "Staff", "Department", ...(r.showMeals ? ["Meals"] : [])]}
                      rows={r.rows.map((x) => [x.date, x.time, x.staff, x.staffDept, ...(r.showMeals ? [x.meals] : [])])}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section icon={Boxes} title="Inventory" count={`${items} item line${items === 1 ? "" : "s"}`}>
          {report.inventory.length === 0 ? (
            <Empty>No inventory departments to show.</Empty>
          ) : (
            <div className="space-y-5">
              {report.inventory.map((inv) => (
                <div key={inv.dept} className="space-y-3">
                  <SubHeading
                    title={inv.dept}
                    badge={inv.perDate ? "Per date" : "All dates"}
                    tone="blue"
                  />
                  {inv.listings.map((l) => (
                    <div key={l.label} className="space-y-1.5 print:break-inside-avoid">
                      {inv.perDate && (
                        <div className="text-xs font-medium text-muted-foreground">{l.label}</div>
                      )}
                      {l.rows.length === 0 ? (
                        <Empty>No items listed.</Empty>
                      ) : (
                        <ReportTable
                          head={["Item", "Required", "Qty", "Prepared", "At warehouse"]}
                          center={[1, 2, 3, 4]}
                          rows={l.rows.map((x) => [
                            x.item,
                            <YesNo key="r" on={x.required} />,
                            String(x.quantity),
                            <YesNo key="p" on={x.prepared} />,
                            <YesNo key="w" on={x.atWarehouse} />,
                          ])}
                        />
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </Section>

        <footer className="border-t pt-3 text-center text-[0.7rem] text-muted-foreground">
          Kristal Media · Evently — read-only event report, generated{" "}
          {new Date(report.generatedAt).toLocaleString("en-GB")}
        </footer>
      </article>
    </div>
  );
}

function Fact({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl border border-t-4 border-t-[#2f6fe4] bg-card p-3 print:break-inside-avoid">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5 text-[#2f6fe4]" />
        <span className="callsign">{label}</span>
      </div>
      <div className="mt-1 text-sm font-semibold break-words">{value || "—"}</div>
    </div>
  );
}

function Section({
  icon: Icon,
  title,
  count,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  count?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2 border-l-4 border-[#2f6fe4] pl-2.5 break-after-avoid">
        <Icon className="h-4 w-4 text-[#2f6fe4]" />
        <h2 className="text-base font-bold tracking-tight">{title}</h2>
        {count && (
          <span className="ml-auto rounded-full bg-[#2f6fe4]/10 px-2.5 py-0.5 text-[0.7rem] font-medium text-[#2f6fe4] dark:text-sky-300">
            {count}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

function SubHeading({
  title,
  badge,
  tone,
  note,
}: {
  title: string;
  badge: string;
  tone: "green" | "amber" | "blue" | "muted";
  note?: string;
}) {
  const toneCls = {
    green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
    amber: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
    blue: "bg-[#2f6fe4]/10 text-[#2f6fe4] dark:text-sky-300 border-[#2f6fe4]/30",
    muted: "bg-muted text-muted-foreground border-border",
  }[tone];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <span className={`rounded-full border px-2 py-0.5 text-[0.65rem] font-medium ${toneCls}`}>{badge}</span>
      {note && <span className="text-[0.7rem] text-muted-foreground">{note}</span>}
    </div>
  );
}

function ReportTable({
  head,
  rows,
  center = [],
  wrap = false,
}: {
  head: string[];
  rows: React.ReactNode[][];
  center?: number[];
  wrap?: boolean;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-[#0b2a4a] text-white">
            {head.map((h, i) => (
              <th
                key={h}
                className={`px-3 py-2 text-[0.7rem] font-semibold uppercase tracking-wider ${center.includes(i) ? "text-center" : "text-left"}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-t even:bg-muted/40 print:break-inside-avoid">
              {r.map((c, ci) => (
                <td
                  key={ci}
                  className={`px-3 py-1.5 align-top ${center.includes(ci) ? "text-center" : ""} ${wrap ? "whitespace-pre-wrap" : ""} ${ci === 0 ? "font-medium" : ""}`}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pairs({ rows }: { rows: EventReport["booking"] }) {
  return (
    <div className="overflow-hidden rounded-lg border">
      <table className="w-full text-sm">
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-t first:border-t-0 even:bg-muted/40">
              <th className="w-[40%] px-3 py-1.5 text-left text-xs font-semibold text-[#0b2a4a] dark:text-sky-200">
                {r.label}
              </th>
              <td className="px-3 py-1.5 break-words">{r.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function YesNo({ on }: { on: boolean }) {
  return on ? (
    <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-emerald-500 text-[0.7rem] font-bold text-white">✓</span>
  ) : (
    <span className="text-muted-foreground">—</span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed p-3 text-center text-xs text-muted-foreground">{children}</div>
  );
}
