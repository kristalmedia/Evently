/**
 * Settings → Notifications: who gets each alert and whether it is also
 * emailed. Browser-safe (types, labels, defaults); the server store is
 * lib/notification-settings.ts.
 */

export type AlertAction =
  | "EVENT_CREATED"
  | "PENDING_APPROVAL"
  | "PARTIALLY_APPROVED"
  | "FULLY_APPROVED"
  | "PENDING_RESOLVE";

export type AlertTarget = "ALL_USERS" | "DEPT_MANAGERS" | "FIRST_APPROVER" | "SECOND_APPROVER";

export interface AlertRule {
  targets: AlertTarget[];
  email: boolean;
}

export type AlertRules = Record<AlertAction, AlertRule>;

export const ALERT_ACTIONS: {
  value: AlertAction;
  label: string;
  description: string;
  /** Targets can't be changed (Pending Resolve goes to the departments
   *  whose items were sent back). */
  fixedTargets?: string;
}[] = [
  {
    value: "EVENT_CREATED",
    label: "New event created",
    description: "A new event (EventID) arrives from Sales' Magnet.",
  },
  {
    value: "PENDING_APPROVAL",
    label: "Pending Approval",
    description:
      "A Super Admin or Sales Admin submits the event for first approval, or every department sent back on Pending Resolve has resubmitted.",
  },
  {
    value: "PARTIALLY_APPROVED",
    label: "Partially Approved",
    description: "The 1st Approver approves the event.",
  },
  {
    value: "FULLY_APPROVED",
    label: "Fully Approved",
    description: "The 2nd Approver approves the event.",
  },
  {
    value: "PENDING_RESOLVE",
    label: "Pending Resolve",
    description: "The 1st or 2nd Approver requests changes.",
    fixedTargets: "Department Managers of the departments asked to make changes",
  },
];

export const ALERT_TARGETS: { value: AlertTarget; label: string }[] = [
  { value: "ALL_USERS", label: "All users" },
  { value: "DEPT_MANAGERS", label: "Department Managers" },
  { value: "FIRST_APPROVER", label: "1st Approver" },
  { value: "SECOND_APPROVER", label: "2nd Approver" },
];

/** Defaults match how Evently notified before these settings existed.
 *  Email is off everywhere (email delivery is switched off for now). */
export const DEFAULT_ALERT_RULES: AlertRules = {
  EVENT_CREATED: { targets: ["DEPT_MANAGERS"], email: false },
  PENDING_APPROVAL: { targets: ["FIRST_APPROVER"], email: false },
  PARTIALLY_APPROVED: { targets: ["SECOND_APPROVER"], email: false },
  FULLY_APPROVED: { targets: ["FIRST_APPROVER"], email: false },
  PENDING_RESOLVE: { targets: ["DEPT_MANAGERS"], email: false },
};

const TARGET_SET = new Set<string>(ALERT_TARGETS.map((t) => t.value));

/** Coerce stored / posted data into valid rules (unknown keys dropped,
 *  missing actions fall back to defaults). */
export function normalizeAlertRules(input: unknown): AlertRules {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out = {} as AlertRules;
  for (const { value, fixedTargets } of ALERT_ACTIONS) {
    const def = DEFAULT_ALERT_RULES[value];
    const r = (src[value] && typeof src[value] === "object" ? src[value] : {}) as Record<string, unknown>;
    let targets = Array.isArray(r.targets)
      ? Array.from(new Set(r.targets.filter((t): t is AlertTarget => typeof t === "string" && TARGET_SET.has(t))))
      : def.targets;
    // "All users" already covers everyone, so it stands alone.
    if (targets.includes("ALL_USERS")) targets = ["ALL_USERS"];
    out[value] = {
      targets: fixedTargets ? def.targets : targets,
      email: typeof r.email === "boolean" ? r.email : def.email,
    };
  }
  return out;
}
