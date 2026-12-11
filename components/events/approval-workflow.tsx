"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LockKeyhole, Send, ShieldCheck, Unlock } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiPath } from "@/lib/api-path";
import type { ApprovalRejection, ResolveItem } from "@/lib/approval";

/**
 * Two-stage approval controls on the event page (lib/approval.ts):
 *
 *   SubmitForApprovalButton  Sales Admin / Super Admin, once every
 *                            department card is green.
 *   ProvideApprovalButton    The approver whose turn it is. Modal: Decision
 *                            (Accept / Reject Approval Request); Reject asks
 *                            for a Reason and the Items to resolve.
 *   RevokeApprovalButton     Approvers, on a Fully Approved event.
 *   ResolveItemsPanel        Pending Resolve: the reason and the items, each
 *                            with "Mark resolved" for its department, then
 *                            "Submit for approval" per responsible
 *                            department. The last department to submit
 *                            sends the event back to the First Approver.
 *
 * The server (/api/kotg/[bookingId]/approval) enforces every rule.
 */

/**
 * One-shot action lock. The ref flips synchronously on the first click, so
 * a double click can't send twice (React state alone updates a frame
 * later). After success the lock stays on: the page refreshes into the new
 * stage (event locked, button gone). Only an error unlocks it for a retry.
 */
function useOneShot() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<void>): Promise<void> {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      lock.current = false;
      setBusy(false);
      toast.error((e as Error).message);
    }
  }
  return { busy, run };
}

async function postApproval(bookingId: string, payload: Record<string, unknown>) {
  const res = await fetch(apiPath(`/api/kotg/${bookingId}/approval`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.error ?? `Failed (${res.status})`);
  }
}

export function SubmitForApprovalButton({
  bookingId,
  eventName,
}: {
  bookingId: string;
  eventName: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { busy, run } = useOneShot();

  function commit() {
    return run(async () => {
      await postApproval(bookingId, { action: "submit" });
      toast.success(`"${eventName}" submitted for approval.`, { position: "bottom-center" });
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button type="button" variant="accent" size="sm" className="gap-1.5" disabled={busy} onClick={() => setOpen(true)}>
        <Send className="h-3.5 w-3.5" />
        Submit for approval
      </Button>
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Submit for approval?</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">{eventName}</span> will be
              locked for editing for every role and sent to the First Approver.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="accent" onClick={commit} disabled={busy} className="gap-1.5">
              <LockKeyhole className="h-4 w-4" />
              {busy ? "Submitting…" : "Submit for approval"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

type Decision = "" | "accept" | "reject";

export function ProvideApprovalButton({
  bookingId,
  eventName,
  stageLabel,
  resolveOptions,
}: {
  bookingId: string;
  eventName: string;
  /** "First approval" / "Second approval" — shown in the modal. */
  stageLabel: string;
  resolveOptions: Omit<ResolveItem, "resolved">[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { busy, run } = useOneShot();
  const [decision, setDecision] = useState<Decision>("");
  const [reason, setReason] = useState("");
  const [items, setItems] = useState<Set<string>>(new Set());

  function reset() {
    setDecision("");
    setReason("");
    setItems(new Set());
  }

  function toggle(key: string, on: boolean) {
    setItems((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function submit() {
    if (decision === "reject") {
      if (!reason.trim()) {
        toast.error("Please give a reason.");
        return;
      }
      if (items.size === 0) {
        toast.error("Tick at least one item to resolve.");
        return;
      }
    }
    await run(async () => {
      await postApproval(
        bookingId,
        decision === "accept"
          ? { action: "accept" }
          : { action: "reject", reason: reason.trim(), itemKeys: Array.from(items) },
      );
      toast.success(
        decision === "accept"
          ? `Approval submitted for "${eventName}".`
          : `Approval request rejected — sent back to resolve.`,
        { position: "bottom-center" },
      );
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  return (
    <>
      <Button type="button" variant="accent" size="sm" className="gap-1.5" disabled={busy} onClick={() => setOpen(true)}>
        <ShieldCheck className="h-3.5 w-3.5" />
        Provide Approval
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (busy) return;
          setOpen(v);
          if (!v) reset();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Provide Approval</DialogTitle>
            <DialogDescription>
              {stageLabel} for <span className="font-medium text-foreground">{eventName}</span>.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="approval-decision">Decision</Label>
              <Select value={decision} onValueChange={(v) => setDecision(v as Decision)}>
                <SelectTrigger id="approval-decision">
                  <SelectValue placeholder="Select a decision" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="accept">Accept Approval Request</SelectItem>
                  <SelectItem value="reject">Reject Approval Request</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {decision === "reject" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="approval-reason">Reason</Label>
                  <Textarea
                    id="approval-reason"
                    rows={4}
                    maxLength={2000}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Items to resolve</Label>
                  <div className="space-y-2 rounded-lg border p-3">
                    {resolveOptions.map((o) => (
                      <label key={o.key} className="flex items-center gap-2.5 text-sm cursor-pointer">
                        <Checkbox
                          checked={items.has(o.key)}
                          onCheckedChange={(v) => toggle(o.key, v === true)}
                        />
                        {o.label}
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>

          {decision && (
            <DialogFooter>
              <Button variant="accent" onClick={submit} disabled={busy} className="gap-1.5">
                {busy ? "Submitting…" : decision === "accept" ? "Submit Approval" : "Submit"}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RevokeApprovalButton({
  bookingId,
  eventName,
}: {
  bookingId: string;
  eventName: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { busy, run } = useOneShot();

  function commit() {
    return run(async () => {
      await postApproval(bookingId, { action: "revoke" });
      toast.success(`Approval revoked — "${eventName}" is unlocked.`, { position: "bottom-center" });
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5 border-amber-500/50 text-amber-700 dark:text-amber-400"
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        <Unlock className="h-3.5 w-3.5" />
        Revoke Approval
      </Button>
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Revoke approval?</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">{eventName}</span> will be
              unlocked for editing and has to be submitted for approval again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="outline" onClick={commit} disabled={busy} className="gap-1.5">
              <Unlock className="h-4 w-4" />
              {busy ? "Saving…" : "Revoke Approval"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface DeptSubmission {
  department: string;
  ready: boolean;
  rosterDone: boolean;
  itemsResolved: boolean;
}

export function ResolveItemsPanel({
  bookingId,
  rejection,
  resolvableKeys,
  deptSubmissions,
}: {
  bookingId: string;
  rejection: ApprovalRejection;
  /** Item keys the viewer may mark resolved (their department). */
  resolvableKeys: string[];
  /** Responsible departments the viewer can submit for (not yet submitted). */
  deptSubmissions: DeptSubmission[];
}) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // Synchronous click lock + keys already done (stay disabled until the
  // refreshed page drops the button).
  const lock = useRef(false);
  const [done, setDone] = useState<Set<string>>(new Set());

  async function act(key: string, fn: () => Promise<void>) {
    if (lock.current || done.has(key)) return;
    lock.current = true;
    setBusyKey(key);
    try {
      await fn();
      setDone((d) => new Set(d).add(key));
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      lock.current = false;
      setBusyKey(null);
    }
  }
  const canResolve = new Set(resolvableKeys);
  const submitted = rejection.submittedDepts ?? {};
  const departments = Array.from(new Set(rejection.items.map((i) => i.department)));

  function submitDept(department: string) {
    return act("dept:" + department, async () => {
      await postApproval(bookingId, { action: "submitDept", department });
      toast.success(`${department} submitted for approval.`, { position: "bottom-center" });
    });
  }

  function resolve(item: ResolveItem) {
    return act(item.key, async () => {
      await postApproval(bookingId, { action: "resolve", itemKey: item.key });
      toast.success(`"${item.label}" marked resolved.`, { position: "bottom-center" });
    });
  }

  return (
    <div className="rounded-xl border border-rose-500/40 bg-rose-500/[0.05] p-4 space-y-3">
      <div>
        <div className="font-medium text-sm">
          Pending Resolve — {rejection.stage === "FIRST" ? "first" : "second"} approval rejected by{" "}
          {rejection.by.name}
        </div>
        <div className="text-xs text-muted-foreground">
          {new Date(rejection.by.at).toLocaleString("en-GB")}. Only the items below are
          unlocked, for their department. Mark each one resolved when it&apos;s fixed,
          then submit your department&apos;s part for approval. The event goes back to
          the First Approver once every department has submitted.
        </div>
      </div>
      <div className="rounded-md border-l-2 border-rose-500/60 bg-background/60 p-2.5 text-sm whitespace-pre-wrap">
        <span className="callsign block mb-1">Reason</span>
        {rejection.reason}
      </div>
      <ul className="space-y-1.5">
        {rejection.items.map((item) => (
          <li
            key={item.key}
            className="flex flex-wrap items-center gap-2 rounded-md border bg-background/60 px-3 py-2 text-sm"
          >
            {item.resolved ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <span className="h-2 w-2 rounded-full bg-rose-500 mx-1" />
            )}
            <span className="font-medium">{item.label}</span>
            <span className="text-xs text-muted-foreground">
              {item.department}
              {(item.key === "booking" || item.key === "client") && " · fix in Magnet"}
            </span>
            <span className="ml-auto text-xs text-muted-foreground">
              {item.resolved ? (
                `Resolved by ${item.resolved.name}`
              ) : canResolve.has(item.key) ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs gap-1"
                  disabled={busyKey !== null || done.has(item.key)}
                  onClick={() => resolve(item)}
                >
                  <CheckCircle2 className="h-3 w-3" />
                  {busyKey === item.key ? "Saving…" : "Mark resolved"}
                </Button>
              ) : (
                "Awaiting " + item.department
              )}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <span className="mr-auto text-xs text-muted-foreground">
          {departments
            .map((d) => (submitted[d] ? `${d}: submitted by ${submitted[d].name}` : `${d}: not submitted`))
            .join(" · ")}
        </span>
        {deptSubmissions.map((d) => (
          <Button
            key={d.department}
            type="button"
            size="sm"
            variant="accent"
            className="gap-1.5"
            disabled={!d.ready || busyKey !== null || done.has("dept:" + d.department)}
            title={
              !d.itemsResolved
                ? `Mark every ${d.department} item resolved first`
                : !d.rosterDone
                  ? `Mark the ${d.department} roster complete first`
                  : undefined
            }
            onClick={() => submitDept(d.department)}
          >
            <Send className="h-3.5 w-3.5" />
            {busyKey === "dept:" + d.department
              ? "Submitting…"
              : deptSubmissions.length > 1
                ? `Submit for approval — ${d.department}`
                : "Submit for approval"}
          </Button>
        ))}
      </div>
    </div>
  );
}
