"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Opens the browser print dialog. Hidden on paper. */
export function PrintButton({ label = "Print" }: { label?: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => window.print()}
      className="gap-2 print:hidden"
    >
      <Printer className="h-3.5 w-3.5" />
      {label}
    </Button>
  );
}
