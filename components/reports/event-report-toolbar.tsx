"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { EventReport } from "@/lib/event-report";
import { downloadEventReportPdf } from "./event-report-pdf";

/** Compact sticky bar above the event report. Never printed. */
export function EventReportToolbar({ report }: { report: EventReport }) {
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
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
    <div className="print:hidden sticky top-16 z-30 -mx-3 sm:-mx-4 md:-mx-8 -mt-3 sm:-mt-4 md:-mt-8 mb-6 border-b bg-card/90 backdrop-blur px-3 sm:px-4 md:px-8 py-2">
      <div className="mx-auto flex max-w-5xl items-center gap-2">
        <Button asChild variant="ghost" size="sm" className="gap-1.5 -ml-2">
          <Link href="/reports">
            <ArrowLeft className="h-3.5 w-3.5" />
            Reports
          </Link>
        </Button>
        <div className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold">{report.eventName}</span>
          <span className="ml-2 hidden font-mono text-xs text-muted-foreground sm:inline">
            {report.refNos.join(", ")}
          </span>
        </div>
        <Button variant="outline" size="sm" onClick={download} disabled={busy} className="gap-1.5">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          Download
        </Button>
        <Button variant="accent" size="sm" onClick={() => window.print()} className="gap-1.5">
          <Printer className="h-3.5 w-3.5" />
          Print
        </Button>
      </div>
    </div>
  );
}
