"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiPath } from "@/lib/api-path";

/** Prints one event's sheet without leaving the page: loads
 *  the event report (/reports/<id>?print=1) in a hidden iframe, whose <AutoPrint /> opens the
 *  print dialog for that frame. The frame is removed after printing. */
export function PrintEventButton({ bookingId, title }: { bookingId: string; title: string }) {
  const [busy, setBusy] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>();

  const cleanup = () => {
    clearTimeout(timerRef.current);
    frameRef.current?.remove();
    frameRef.current = null;
    setBusy(false);
  };

  useEffect(() => cleanup, []);

  function print() {
    if (busy) return;
    cleanup();
    setBusy(true);
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    // Off-screen but laid out at a desktop width so the page renders fully.
    Object.assign(frame.style, {
      position: "fixed",
      left: "-10000px",
      top: "0",
      width: "1200px",
      height: "900px",
      border: "0",
    });
    frame.onload = () => {
      const win = frame.contentWindow;
      if (!win) return cleanup();
      setBusy(false);
      win.addEventListener("afterprint", () => setTimeout(cleanup, 500));
    };
    frame.src = apiPath(`/reports/${encodeURIComponent(bookingId)}?print=1`);
    document.body.appendChild(frame);
    frameRef.current = frame;
    // Safety net: drop the frame if printing never starts.
    timerRef.current = setTimeout(cleanup, 120_000);
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={print}
      disabled={busy}
      className="h-8 gap-1.5 border-[#2f6fe4]/40 text-[#2f6fe4] hover:bg-[#2f6fe4]/10 dark:text-sky-300"
      title={"Print the event report for " + title}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
      {busy ? "Preparing…" : "Print"}
    </Button>
  );
}
