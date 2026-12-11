import { query } from "./db";
import { ruleRoleOf } from "./permissions";
import { getAllUsers, pushNotificationTo, sendEmail } from "./store";
import { publicUrl } from "./public-url";
import type { Notification, User } from "./types";
import {
  normalizeAlertRules,
  type AlertAction,
  type AlertRule,
  type AlertRules,
} from "./notification-rules";

/**
 * Server side of Settings → Notifications. Rules live in app_settings
 * (key "notification_rules") with a per-process read cache, like the other
 * stores (load at start-up in lib/db-init.ts).
 */

const KEY = "notification_rules";
const g = globalThis as unknown as { __kristal_alert_rules?: AlertRules };

export async function loadNotificationRulesFromDb(): Promise<void> {
  const rows = await query<{ data: unknown }>("SELECT data FROM app_settings WHERE key = $1", [KEY]);
  g.__kristal_alert_rules = normalizeAlertRules(rows[0]?.data);
}

export function getNotificationRules(): AlertRules {
  return g.__kristal_alert_rules ?? normalizeAlertRules(undefined);
}

export function getAlertRule(action: AlertAction): AlertRule {
  return getNotificationRules()[action];
}

export async function saveNotificationRules(input: unknown): Promise<AlertRules> {
  const rules = normalizeAlertRules(input);
  await query(
    `INSERT INTO app_settings (key, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [KEY, JSON.stringify(rules)],
  );
  g.__kristal_alert_rules = rules;
  return rules;
}

function active(): User[] {
  return getAllUsers().filter((u) => u.status === "active");
}

/** Users an alert goes to under its rule's targets. Pending Resolve is
 *  fixed: pass the departments asked to make changes. */
export function alertRecipients(action: AlertAction, opts?: { departments?: string[] }): User[] {
  const users = active();
  if (action === "PENDING_RESOLVE") {
    const depts = new Set(opts?.departments ?? []);
    return users.filter((u) => ruleRoleOf(u) === "ADMIN" && depts.has(u.department));
  }
  const targets = new Set(getAlertRule(action).targets);
  if (targets.has("ALL_USERS")) return users;
  return users.filter((u) => {
    const r = ruleRoleOf(u);
    return (
      (targets.has("DEPT_MANAGERS") && r === "ADMIN") ||
      (targets.has("FIRST_APPROVER") && r === "FIRST_APPROVER") ||
      (targets.has("SECOND_APPROVER") && r === "SECOND_APPROVER")
    );
  });
}

/** Emails one alert to the given users when the action's Email box is
 *  ticked. Delivery still obeys EMAIL_NOTIFICATIONS_ENABLED (off = logged
 *  as simulated, nothing sent). Never throws. */
export async function emailAlert(
  action: AlertAction,
  users: User[],
  msg: { title: string; body?: string; eventId?: string },
): Promise<void> {
  if (!getAlertRule(action).email) return;
  const link = msg.eventId ? publicUrl(`/events/${encodeURIComponent(msg.eventId)}`) : "";
  const body = [msg.body ?? "", link ? `Open the event: ${link}` : ""].filter(Boolean).join("\n\n");
  for (const u of users) {
    if (!u.email) continue;
    try {
      await sendEmail({ to: u.email, subject: `[Evently] ${msg.title}`, body });
    } catch (e) {
      console.error("[alerts] email failed", e);
    }
  }
}

// ─── New event created (Magnet) ────────────────────────────────────────────

const POLL_MS = 60_000;
const gp = globalThis as unknown as { __kristal_magnet_poll?: ReturnType<typeof setInterval> };

/** Check the Sheet every minute so "New event created" goes out even when
 *  nobody has Evently open (a page visit also checks, via the same fetch).
 *  Started once per server process from instrumentation.ts. */
let pollFailing = false;

export function startMagnetEventPoll(): void {
  if (gp.__kristal_magnet_poll) return;
  gp.__kristal_magnet_poll = setInterval(() => {
    import("./google-sheets")
      .then((m) => m.getKotgBookingsWithClients())
      .then(() => { pollFailing = false; })
      .catch((e) => {
        if (!pollFailing) console.error("[alerts] Magnet poll failed (logged once until it recovers)", e);
        pollFailing = true;
      });
  }, POLL_MS);
}

const SEEDED_KEY = "seen_magnet_events_seeded";

/**
 * Called after each fresh Sheet fetch with the Active events (Sales saved
 * the event as Active in Magnet). Each EventID alerts once, ever: the
 * insert into seen_magnet_events is the dedupe, so restarts, refreshes or
 * an event flipping status and back never alert again. The very first run
 * only records (existing events don't all alert at once). Never throws.
 */
export async function detectNewMagnetEvents(
  events: { eventId: string; bookingId: string; name: string }[],
): Promise<void> {
  try {
    if (events.length === 0) return; // nothing Active (or a failed fetch) — nothing to record
    const ids = events.map((e) => e.eventId);
    const seeded = (await query("SELECT 1 FROM app_settings WHERE key = $1", [SEEDED_KEY])).length > 0;
    const inserted = await query<{ event_id: string }>(
      `INSERT INTO seen_magnet_events (event_id)
       SELECT unnest($1::text[]) ON CONFLICT DO NOTHING RETURNING event_id`,
      [ids],
    );
    if (!seeded) {
      await query(
        `INSERT INTO app_settings (key, data) VALUES ($1, 'true'::jsonb) ON CONFLICT DO NOTHING`,
        [SEEDED_KEY],
      );
      return;
    }
    const fresh = new Set(inserted.map((r) => r.event_id));
    if (fresh.size === 0) return;
    const recipients = alertRecipients("EVENT_CREATED");
    for (const e of events) {
      if (!fresh.has(e.eventId)) continue;
      const msg: Omit<Notification, "id" | "createdAt" | "recipientUserId"> = {
        kind: "EVENT_CREATED",
        title: `New event: ${e.name}`,
        body: `Sales confirmed a new event (${e.eventId}) in Magnet. Open it to fill in your department's part.`,
        eventId: e.bookingId,
      };
      for (const u of recipients) await pushNotificationTo(u.id, msg);
      await emailAlert("EVENT_CREATED", recipients, msg);
    }
  } catch (e) {
    console.error("[alerts] new-event detection failed", e);
  }
}
