"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, LockKeyhole, ShieldCheck, Unlock } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiPath } from "@/lib/api-path";

/**
 * Manager-only approve / revoke control with a confirmation dialog.
 *
 *   variant="table"  Event listing: "Review & Approve" / "Revoke Approval".
 *                    The dialog also links to the event so the Manager can
 *                    review it first.
 *   variant="page"   Event page (top and bottom): "Submit Approval" /
 *                    "Revoke Approval".
 *
 * Approving locks every input and button on the event for every role,
 * Super Admin included; revoking unlocks it for Admins to edit. The server
 * (/api/kotg/[bookingId]/approval) enforces the Manager-only rule.
 */
export function ApprovalButton({
  bookingId,
  approved,
  eventName,
  variant,
}: {
  bookingId: string;
  approved: boolean;
  eventName: string;
  variant: "table" | "page";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const label = approved
    ? "Revoke Approval"
    : variant === "table"
      ? "Review & Approve"
      : "Submit Approval";

  async function commit() {
    setBusy(true);
    try {
      const res = await fetch(apiPath(`/api/kotg/${bookingId}/approval`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: !approved }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Failed (${res.status})`);
      }
      toast.success(
        approved
          ? `Approval revoked — "${eventName}" is unlocked for editing.`
          : `"${eventName}" approved and locked.`,
        { position: "bottom-center" },
      );
      setOpen(false);
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={approved ? "outline" : "accent"}
        className={
          approved
            ? "gap-1.5 h-7 px-2.5 text-xs border-amber-500/50 text-amber-700 dark:text-amber-400"
            : "gap-1.5 h-7 px-2.5 text-xs"
        }
        onClick={() => setOpen(true)}
      >
        {approved ? <Unlock className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
        {label}
      </Button>
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{approved ? "Revoke approval?" : "Approve this event?"}</DialogTitle>
            <DialogDescription>
              {approved ? (
                <>
                  <span className="font-medium text-foreground">{eventName}</span> will be
                  unlocked so Admins can edit rosters, inventory and the other
                  forms again.
                </>
              ) : (
                <>
                  Approving{" "}
                  <span className="font-medium text-foreground">{eventName}</span> locks
                  every input field and button on the event for all users and
                  roles, including Super Admin, until a Manager revokes the
                  approval.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          {variant === "table" && (
            <Link
              href={`/events/${bookingId}`}
              className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open the event to review it first
            </Link>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant={approved ? "outline" : "accent"}
              onClick={commit}
              disabled={busy}
              className="gap-1.5"
            >
              {approved ? <Unlock className="h-4 w-4" /> : <LockKeyhole className="h-4 w-4" />}
              {busy ? "Saving…" : approved ? "Revoke Approval" : "Approve & lock"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
