"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiPath } from "@/lib/api-path";
import type { EventReport } from "@/lib/event-report";
import { downloadEventReportPdf } from "./event-report-pdf";

/** Downloads one event's report as a PDF without leaving the Reports list. */
export function DownloadEventButton({ bookingId, title }: { bookingId: string; title: string }) {
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      const res = await fetch(apiPath(`/api/reports/${encodeURIComponent(bookingId)}`), { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const report = (await res.json()) as EventReport;
      await downloadEventReportPdf(report);
      toast.success("Report downloaded");
    } catch (err) {
      console.error(err);
      toast.error("Download failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={download}
      disabled={busy}
      className="h-8 gap-1.5"
      title={"Download the event report for " + title + " (PDF)"}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
      Download
    </Button>
  );
}
