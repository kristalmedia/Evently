import type { EventStatus } from "./types";

/**
 * Two-stage event approval workflow (Nov 2026). Browser-safe: no server
 * imports, so client components use these types and helpers too.
 *
 *   DRAFT               Not submitted (or approval revoked). Normal editing
 *                       rules apply.
 *   PENDING_FIRST       Submitted by a Sales Admin / Super Admin once every
 *                       department card is green. Whole event locked; the
 *                       First Approver reviews.
 *   PARTIALLY_APPROVED  First Approver accepted. Still locked; the Second
 *                       Approver reviews.
 *   FULLY_APPROVED      Second Approver accepted. Locked for every role.
 *   PENDING_RESOLVE     An approver rejected, with a reason and the items to
 *                       resolve. Only those items unlock, and only for their
 *                       responsible department. Each item is marked
 *                       resolved; then each responsible department's Admin
 *                       submits their part for approval. When every
 *                       responsible department has submitted, the event goes
 *                       back to the First Approver (PENDING_FIRST).
 */
export type ApprovalStage =
  | "DRAFT"
  | "PENDING_FIRST"
  | "PARTIALLY_APPROVED"
  | "FULLY_APPROVED"
  | "PENDING_RESOLVE";

export interface ApprovalActor {
  userId: string;
  name: string;
  at: string;
}

/** One "Items to resolve" entry on a rejection. */
export interface ResolveItem {
  /** "booking" | "client" | "budget" | "roster:<Dept>" | "inventory:<Dept>" */
  key: string;
  label: string;
  /** Department responsible for resolving it. */
  department: string;
  resolved?: ApprovalActor;
}

export interface ApprovalRejection {
  stage: "FIRST" | "SECOND";
  reason: string;
  items: ResolveItem[];
  by: ApprovalActor;
  /** Responsible departments that have resolved their items and submitted
   *  for approval again, by department name. */
  submittedDepts?: Record<string, ApprovalActor>;
}

export type ApprovalHistoryAction =
  | "SUBMITTED"
  | "FIRST_APPROVED"
  | "SECOND_APPROVED"
  | "REJECTED"
  | "ITEM_RESOLVED"
  | "DEPT_SUBMITTED"
  | "REVOKED";

export interface ApprovalHistoryEntry {
  action: ApprovalHistoryAction;
  by: ApprovalActor;
  note?: string;
}

export interface EventApprovalWorkflow {
  stage: ApprovalStage;
  submitted?: ApprovalActor;
  firstApproval?: ApprovalActor;
  secondApproval?: ApprovalActor;
  /** The latest rejection (kept while PENDING_RESOLVE, and afterwards for
   *  reference until the next submission). */
  rejection?: ApprovalRejection;
  history: ApprovalHistoryEntry[];
}

export const APPROVAL_STAGE_LABEL: Record<ApprovalStage, string> = {
  DRAFT: "Not submitted",
  PENDING_FIRST: "Pending Approval",
  PARTIALLY_APPROVED: "Partially Approved",
  FULLY_APPROVED: "Fully Approved",
  PENDING_RESOLVE: "Pending Resolve",
};

/** Event-status badge value for each active stage (DRAFT → none). */
export const APPROVAL_STAGE_STATUS: Partial<Record<ApprovalStage, EventStatus>> = {
  PENDING_FIRST: "PENDING_FIRST_APPROVAL",
  PARTIALLY_APPROVED: "PARTIALLY_APPROVED",
  FULLY_APPROVED: "FULLY_APPROVED",
  PENDING_RESOLVE: "PENDING_RESOLVE",
};

/** Booking details and Client & Contact come from the Magnet Sheet — Sales
 *  fixes them in Magnet. Budget Summary is HR's meal allowance. */
export const SALES_DEPARTMENT = "Sales";
export const HR_DEPARTMENT = "HR";

/** Every item an approver can tick, in modal order. */
export function resolveItemOptions(departments: string[]): Omit<ResolveItem, "resolved">[] {
  return [
    { key: "booking", label: "Booking details", department: SALES_DEPARTMENT },
    { key: "client", label: "Client & Contact", department: SALES_DEPARTMENT },
    { key: "budget", label: "Budget Summary", department: HR_DEPARTMENT },
    ...departments.map((d) => ({ key: `roster:${d}`, label: `Rosters > ${d}`, department: d })),
    ...departments.map((d) => ({ key: `inventory:${d}`, label: `Inventory > ${d}`, department: d })),
  ];
}

export function stageOf(wf: EventApprovalWorkflow | undefined | null): ApprovalStage {
  return wf?.stage ?? "DRAFT";
}

/** What a write touches — used to decide whether the approval lock allows it. */
export type WriteScope =
  | { kind: "roster"; dept: string }
  | { kind: "inventory"; dept: string }
  | { kind: "budget" }
  | { kind: "other" };

function scopeKey(scope: WriteScope): string | null {
  if (scope.kind === "roster") return `roster:${scope.dept}`;
  if (scope.kind === "inventory") return `inventory:${scope.dept}`;
  if (scope.kind === "budget") return "budget";
  return null;
}

/** May this part of the event be written in the current approval stage?
 *  DRAFT: yes. PENDING_RESOLVE: only parts with an unresolved item to
 *  resolve. Every other stage: nothing. (Department / role rules are
 *  checked separately.) */
export function isWritableUnderApproval(
  wf: EventApprovalWorkflow | undefined | null,
  scope: WriteScope,
): boolean {
  const stage = stageOf(wf);
  if (stage === "DRAFT") return true;
  if (stage !== "PENDING_RESOLVE") return false;
  const key = scopeKey(scope);
  if (!key) return false;
  return !!wf?.rejection?.items.some((i) => i.key === key && !i.resolved);
}

/** True when nothing at all can be edited (every stage but DRAFT /
 *  PENDING_RESOLVE). */
export function isFullyLocked(wf: EventApprovalWorkflow | undefined | null): boolean {
  const stage = stageOf(wf);
  return stage !== "DRAFT" && stage !== "PENDING_RESOLVE";
}

export function unresolvedItems(wf: EventApprovalWorkflow | undefined | null): ResolveItem[] {
  if (stageOf(wf) !== "PENDING_RESOLVE") return [];
  return wf?.rejection?.items.filter((i) => !i.resolved) ?? [];
}

/** A department card is green when its roster is marked complete and has
 *  at least one shift (same rule as the Evently workflow chips). */
export function isDeptRosterDone(
  roster: { completed: boolean; slots: unknown[] } | undefined | null,
): boolean {
  return !!roster && roster.completed === true && roster.slots.length > 0;
}

/** Every registered department's card is green. */
export function allDeptRostersDone(
  rosterByDept: Partial<Record<string, { completed: boolean; slots: unknown[] }>>,
  departments: string[],
): boolean {
  return departments.length > 0 && departments.every((d) => isDeptRosterDone(rosterByDept[d]));
}

/** Responsible departments of the current rejection, in item order. */
export function responsibleDepts(wf: EventApprovalWorkflow | undefined | null): string[] {
  if (stageOf(wf) !== "PENDING_RESOLVE") return [];
  return Array.from(new Set(wf?.rejection?.items.map((i) => i.department) ?? []));
}

/** Responsible departments that haven't submitted their part yet. */
export function pendingResolveDepts(wf: EventApprovalWorkflow | undefined | null): string[] {
  const done = wf?.rejection?.submittedDepts ?? {};
  return responsibleDepts(wf).filter((d) => !done[d]);
}

/** Every item of this department is resolved. */
export function deptItemsResolved(wf: EventApprovalWorkflow | undefined | null, dept: string): boolean {
  return !!wf?.rejection?.items.filter((i) => i.department === dept).every((i) => i.resolved);
}
