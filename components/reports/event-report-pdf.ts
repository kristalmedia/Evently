import type { EventReport } from "@/lib/event-report";

const NAVY: [number, number, number] = [11, 42, 74];
const BLUE: [number, number, number] = [47, 111, 228];
const ZEBRA: [number, number, number] = [242, 246, 251];

function safeName(s: string): string {
  return s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "event";
}

/** Builds the event report as an A4 PDF (same content as the page). */
export async function downloadEventReportPdf(report: EventReport): Promise<void> {
  const { default: jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;
  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const M = 36;
  type WithLast = { lastAutoTable?: { finalY: number } };
  const lastY = () => (doc as unknown as WithLast).lastAutoTable?.finalY ?? 0;

  // Header band
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, W, 78, "F");
  doc.setFillColor(...BLUE);
  doc.rect(0, 78, W, 4, "F");
  doc.setTextColor(170, 205, 255);
  doc.setFontSize(7);
  doc.text("KRISTAL MEDIA  ·  EVENTLY  ·  EVENT REPORT", M, 24);
  doc.setTextColor(255);
  doc.setFontSize(18);
  doc.setFont("helvetica", "bold");
  doc.text(doc.splitTextToSize(report.eventName, W - 2 * M - 120)[0], M, 48);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text(
    [report.refNos.join(", "), report.statusLabel, report.approvalLabel].filter(Boolean).join("  ·  "),
    M,
    64,
  );
  doc.text("Generated " + new Date(report.generatedAt).toLocaleString("en-GB"), W - M, 64, { align: "right" });

  let y = 100;
  const section = (title: string) => {
    if (y > doc.internal.pageSize.getHeight() - 90) {
      doc.addPage();
      y = M;
    }
    doc.setFillColor(...BLUE);
    doc.rect(M, y - 9, 3, 12, "F");
    doc.setTextColor(...NAVY);
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.text(title, M + 9, y);
    doc.setFont("helvetica", "normal");
    y += 8;
  };
  const table = (head: string[], body: (string | number)[][], opts: Record<string, unknown> = {}) => {
    autoTable(doc, {
      startY: y,
      head: [head],
      body: body.length ? body : [[{ content: "Nothing recorded.", colSpan: head.length, styles: { textColor: 140, fontStyle: "italic" } }] as never],
      margin: { left: M, right: M },
      theme: "grid",
      styles: { fontSize: 8, cellPadding: 4, lineColor: [221, 228, 238], lineWidth: 0.5 },
      headStyles: { fillColor: NAVY, textColor: 255, fontStyle: "bold" },
      alternateRowStyles: { fillColor: ZEBRA },
      ...opts,
    });
    y = lastY() + 18;
  };
  const pairs = (rows: { label: string; value: string }[]) =>
    table(["Field", "Value"], rows.map((r) => [r.label, r.value]), {
      columnStyles: { 0: { cellWidth: 150, fontStyle: "bold", textColor: NAVY } },
    });

  section("Overview");
  pairs([
    { label: "Start", value: report.startDate },
    { label: "End", value: report.endDate },
    { label: "Days", value: String(report.dayCount || "—") },
    { label: "Venue", value: report.venue },
    { label: "Client", value: report.client },
    ...report.approvalTrail.map((a) => ({
      label: a.label,
      value: a.name + " — " + new Date(a.at).toLocaleString("en-GB"),
    })),
  ]);
  section("Services");
  table(["Service", "Notes"], report.services.map((s) => [s.service, s.notes]));
  section("Booking details");
  pairs(report.booking);
  section("Client & contact");
  pairs(report.contact);
  if (report.budget) {
    section("Budget summary");
    pairs(report.budget);
  }

  for (const r of report.rosters) {
    section(`Roster — ${r.dept}  (${r.state})`);
    const head = ["Date", "Shift", "Staff", "Department", ...(r.showMeals ? ["Meals"] : [])];
    table(
      head,
      r.rows.map((x) => [x.date, x.time, x.staff, x.staffDept, ...(r.showMeals ? [x.meals] : [])]),
    );
  }

  for (const inv of report.inventory) {
    for (const l of inv.listings) {
      section(`Inventory — ${inv.dept}${inv.perDate ? `  (${l.label})` : ""}`);
      table(
        ["Item", "Required", "Qty", "Prepared", "At warehouse"],
        l.rows.map((x) => [x.item, x.required ? "Yes" : "No", x.quantity, x.prepared ? "Yes" : "No", x.atWarehouse ? "Yes" : "No"]),
        { columnStyles: { 1: { halign: "center" }, 2: { halign: "center" }, 3: { halign: "center" }, 4: { halign: "center" } } },
      );
    }
  }

  // Footer on every page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    const H = doc.internal.pageSize.getHeight();
    doc.setFontSize(7);
    doc.setTextColor(...NAVY);
    doc.text("Kristal Media · Evently", M, H - 18);
    doc.setTextColor(120);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 18, { align: "right" });
  }

  doc.save(`evently-report-${safeName(report.eventName)}.pdf`);
}
