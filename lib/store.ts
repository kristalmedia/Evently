import type {
  AuditEntry,
  AuditKind,
  EventCategory,
  EventConcept,
  EventListRow,
  EventVenue,
  Notification,
  User,
  VerificationStatus,
} from "./types";
import { DEFAULT_CATEGORIES } from "./constants";
import { SEED_EVENTS, SEED_VENUES } from "./mock-data";
import { makeId } from "./utils";
import { query } from "./db";

/**
 * Users + audit log live in PostgreSQL (tables `users`, `audit_log`).
 * Reads come from a per-process cache loaded at start-up
 * (lib/db-init.ts → loadUsersFromDb); every write is awaited against
 * Postgres FIRST and only then applied to the cache, so the cache can never
 * hold something the database doesn't.
 *
 * In-app notifications live in PostgreSQL too (table notifications), with
 * the same write-through cache. The legacy EventConcept events / venues /
 * categories remain static in-process data.
 */
type Store = {
  events: Map<string, EventConcept>;
  venues: Map<string, EventVenue>;
  categories: Map<string, EventCategory>;
  notifications: Map<string, Notification>;
};

const g = globalThis as unknown as {
  __kristal_store?: Store;
  __kristal_users?: Map<string, User>;
};

function seed(): Store {
  const events = new Map(SEED_EVENTS.map((e) => [e.id, e]));
  const venues = new Map(SEED_VENUES.map((v) => [v.id, v]));
  const categories = new Map(DEFAULT_CATEGORIES.map((c) => [c.id, c]));
  const notifications = new Map<string, Notification>();
  return { events, venues, categories, notifications };
}

export const store: Store = g.__kristal_store ?? (g.__kristal_store = seed());


// ─── Users (PostgreSQL) ────────────────────────────────────────────────────

function users(): Map<string, User> {
  if (!g.__kristal_users) {
    throw new Error("Evently database not loaded yet (users).");
  }
  return g.__kristal_users;
}

/** Load (or reload) every user from Postgres into the read cache. */
export async function loadUsersFromDb(): Promise<void> {
  const rows = await query<{ data: User }>("SELECT data FROM users");
  g.__kristal_users = new Map(rows.map((r) => [r.data.id, r.data]));
}

/** Insert-or-update one user row. Used by every user write below. */
async function saveUser(user: User): Promise<User> {
  await query(
    `INSERT INTO users (id, email, full_name, department, role, status, data, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (id) DO UPDATE SET
       email = EXCLUDED.email, full_name = EXCLUDED.full_name,
       department = EXCLUDED.department, role = EXCLUDED.role,
       status = EXCLUDED.status, data = EXCLUDED.data, updated_at = now()`,
    [
      user.id,
      user.email,
      user.fullName,
      user.department,
      user.role,
      user.status,
      JSON.stringify(user),
    ],
  );
  users().set(user.id, user);
  return user;
}

export function getAllUsers(): User[] {
  return Array.from(users().values()).sort((a, b) =>
    a.fullName.localeCompare(b.fullName),
  );
}
export function getUserById(id: string) {
  return users().get(id) ?? null;
}
export function getUserByEmail(email: string) {
  const e = email.toLowerCase();
  for (const u of users().values()) if (u.email.toLowerCase() === e) return u;
  return null;
}
export async function upsertUser(user: User): Promise<User> {
  return saveUser(user);
}
export async function deleteUser(id: string): Promise<boolean> {
  const rows = await query("DELETE FROM users WHERE id = $1 RETURNING id", [id]);
  users().delete(id);
  return rows.length > 0;
}

/**
 * Create a new user in INVITED state with a fresh invitation token.
 * They must complete `/auth/set-password` before they're VERIFIED.
 */
export async function inviteUser(input: Omit<User, "id" | "createdAt" | "verificationStatus" | "invitationToken" | "invitedAt" | "verifiedAt" | "passwordHash" | "status"> & { status?: "active" | "disabled" }): Promise<User> {
  const now = new Date().toISOString();
  const record: User = {
    ...input,
    id: makeId("u"),
    status: input.status ?? "active",
    verificationStatus: "INVITED" as VerificationStatus,
    invitationToken: makeId("tok"),
    invitedAt: now,
    createdAt: now,
  };
  return saveUser(record);
}

/**
 * Provision a Viewer account for a user who signed in via Microsoft Entra ID
 * but doesn't exist in Evently yet. No department until a Super
 * Admin corrects it on the Users page.
 */
export async function provisionEntraUser(input: { email: string; fullName: string }): Promise<User> {
  const now = new Date().toISOString();
  const record: User = {
    id: makeId("u"),
    fullName: input.fullName,
    email: input.email,
    department: "",
    jobTitle: "Auto-provisioned via Microsoft sign-in",
    role: "VIEWER",
    status: "active",
    verificationStatus: "VERIFIED",
    verifiedAt: now,
    createdAt: now,
    lastLoginAt: now,
  };
  return saveUser(record);
}

/** Regenerate the invitation token (used by "Resend invite" action). */
export async function refreshInvitation(id: string): Promise<User | null> {
  const user = users().get(id);
  if (!user || user.verificationStatus !== "INVITED") return null;
  return saveUser({
    ...user,
    invitationToken: makeId("tok"),
    invitedAt: new Date().toISOString(),
  });
}

/** Find a user by their invitation token — used by /auth/set-password. */
export function findUserByInvitationToken(token: string): User | null {
  for (const u of users().values()) {
    if (u.invitationToken === token && u.verificationStatus === "INVITED") return u;
  }
  return null;
}

/** Complete verification — burn the token, mark verified, store password hash. */
export async function verifyUserPassword(token: string, passwordHash: string): Promise<User | null> {
  const user = findUserByInvitationToken(token);
  if (!user) return null;
  return saveUser({
    ...user,
    verificationStatus: "VERIFIED",
    verifiedAt: new Date().toISOString(),
    invitationToken: undefined,
    passwordHash,
  });
}

// ─── Event queries ─────────────────────────────────────────────────────────
export function getAllEvents(): EventConcept[] {
  return Array.from(store.events.values()).sort(
    (a, b) => +new Date(b.s1.startDate) - +new Date(a.s1.startDate)
  );
}

export function getEventById(id: string) {
  return store.events.get(id) ?? null;
}

export function createEvent(input: Omit<EventConcept, "id" | "createdAt" | "updatedAt">): EventConcept {
  const id = makeId("evt");
  const now = new Date().toISOString();
  const record: EventConcept = { ...input, id, createdAt: now, updatedAt: now };
  store.events.set(id, record);
  return record;
}

export function updateEvent(id: string, patch: Partial<EventConcept>): EventConcept | null {
  const existing = store.events.get(id);
  if (!existing) return null;
  const updated: EventConcept = {
    ...existing,
    ...patch,
    id,
    updatedAt: new Date().toISOString(),
  };
  store.events.set(id, updated);
  return updated;
}

export function deleteEvent(id: string) {
  return store.events.delete(id);
}

/** Compact row projection for lists / dashboards */
export function projectRow(e: EventConcept): EventListRow {
  const now = Date.now();
  const start = +new Date(e.s1.startDate);
  const end = +new Date(e.s1.endDate);
  const isLive = e.status === "ONGOING" || (now >= start && now <= end && e.s8.liveBroadcast === "YES");
  return {
    id: e.id,
    title: e.s1.eventName,
    refNo: e.s1.eventRefNo,
    category: e.category,
    venue: e.s1.venue,
    organizer: e.s1.conceptPreparedBy,
    startDate: e.s1.startDate,
    endDate: e.s1.endDate,
    status: e.status,
    priority: e.priority,
    isLive,
  };
}

export function getEventRows(): EventListRow[] {
  return getAllEvents().map(projectRow);
}

// ─── Reference data ────────────────────────────────────────────────────────
export function getVenues() {
  return Array.from(store.venues.values());
}
export function getCategories() {
  return Array.from(store.categories.values());
}

// ─── Notifications (PostgreSQL table notifications) ───────────────────────

/** Load every notification into the read cache (lib/db-init.ts). */
export async function loadNotificationsFromDb(): Promise<void> {
  const rows = await query<{ data: Notification }>("SELECT data FROM notifications");
  store.notifications.clear();
  for (const r of rows) store.notifications.set(r.data.id, r.data);
}

async function saveNotification(n: Notification): Promise<Notification> {
  await query(
    `INSERT INTO notifications (id, recipient_user_id, data, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
    [n.id, n.recipientUserId, JSON.stringify(n), n.createdAt],
  );
  store.notifications.set(n.id, n);
  return n;
}

export function getNotifications(userId: string) {
  return Array.from(store.notifications.values())
    .filter((n) => n.recipientUserId === userId)
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
}

export function getUnreadCount(userId: string) {
  return getNotifications(userId).filter((n) => !n.readAt).length;
}

export async function pushNotification(n: Omit<Notification, "id" | "createdAt">) {
  return saveNotification({ ...n, id: makeId("ntf"), createdAt: new Date().toISOString() });
}

export async function markNotificationRead(id: string) {
  const n = store.notifications.get(id);
  if (!n) return null;
  return saveNotification({ ...n, readAt: new Date().toISOString() });
}

/** Mark every unread notification of one user as read (Notifications page). */
export async function markAllNotificationsRead(userId: string): Promise<number> {
  const unread = getNotifications(userId).filter((n) => !n.readAt);
  const now = new Date().toISOString();
  for (const n of unread) await saveNotification({ ...n, readAt: now });
  return unread.length;
}

export async function markNotificationToastShown(id: string, userId: string) {
  const n = store.notifications.get(id);
  if (!n || n.recipientUserId !== userId) return null;
  return saveNotification({ ...n, toastShown: true });
}

/**
 * Broadcast a notification to every active user in the system.
 */
export async function broadcastNotification(input: Omit<Notification, "id" | "createdAt" | "recipientUserId">) {
  const active = getAllUsers().filter((u) => u.status === "active");
  const created: Notification[] = [];
  for (const u of active) created.push(await pushNotificationTo(u.id, input));
  return created;
}

// ─── Audit log (spec §8) — PostgreSQL table audit_log ──────────────────────
export async function logAudit(input: {
  kind: AuditKind;
  actor: { id: string; email: string; fullName: string };
  eventId?: string;
  eventRefNo?: string;
  targetUserId?: string;
  details?: string;
}): Promise<AuditEntry> {
  const entry: AuditEntry = {
    id: makeId("aud"),
    kind: input.kind,
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    actorName: input.actor.fullName,
    eventId: input.eventId,
    eventRefNo: input.eventRefNo,
    targetUserId: input.targetUserId,
    details: input.details,
    createdAt: new Date().toISOString(),
  };
  await query(
    `INSERT INTO audit_log (id, kind, actor_user_id, actor_email, actor_name, event_id, event_ref_no, target_user_id, details, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [entry.id, entry.kind, entry.actorUserId, entry.actorEmail, entry.actorName,
     entry.eventId ?? null, entry.eventRefNo ?? null, entry.targetUserId ?? null,
     entry.details ?? null, entry.createdAt],
  );
  return entry;
}

export async function getAuditEntries(limit = 500): Promise<AuditEntry[]> {
  const rows = await query<{
    id: string; kind: AuditKind; actor_user_id: string; actor_email: string; actor_name: string;
    event_id: string | null; event_ref_no: string | null; target_user_id: string | null;
    details: string | null; created_at: Date;
  }>("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT $1", [limit]);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    actorUserId: r.actor_user_id,
    actorEmail: r.actor_email,
    actorName: r.actor_name,
    eventId: r.event_id ?? undefined,
    eventRefNo: r.event_ref_no ?? undefined,
    targetUserId: r.target_user_id ?? undefined,
    details: r.details ?? undefined,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

// ─── Notification action mark ──────────────────────────────────────────────
export async function markNotificationActed(id: string) {
  const n = store.notifications.get(id);
  if (!n) return null;
  return saveNotification({ ...n, actedOn: true, readAt: n.readAt ?? new Date().toISOString() });
}

/** Send a notification to a specific user (unlike broadcast which fans out). */
export async function pushNotificationTo(
  recipientUserId: string,
  input: Omit<Notification, "id" | "createdAt" | "recipientUserId">
) {
  return saveNotification({
    ...input,
    id: makeId("ntf"),
    createdAt: new Date().toISOString(),
    recipientUserId,
  });
}

/**
 * Return the next unused EVENTLY-EVT-#### reference key.
 * Scans every existing event's ref no. and finds the next slot.
 */
export function nextSequentialRefKey(): string {
  let max = 0;
  for (const e of store.events.values()) {
    const m = e.s1.eventRefNo?.match(/EVENTLY-EVT-(\d{4})/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  const next = String(max + 1).padStart(4, "0");
  return `EVENTLY-EVT-${next}`;
}

// ─── Simulated email log + real delivery (spec §3) ─────────────────────────
import { deliverMail, transportStatus, type MailResult } from "./email-transport";

export interface SentEmail {
  id: string;
  to: string;
  subject: string;
  body: string;
  sentAt: string;
  delivered: boolean;
  simulated: boolean;
  error?: string;
  messageId?: string;
}
const emailStore: { emails: Map<string, SentEmail> } =
  (globalThis as unknown as { __kristal_email?: { emails: Map<string, SentEmail> } }).__kristal_email
  ?? ((globalThis as unknown as { __kristal_email?: { emails: Map<string, SentEmail> } }).__kristal_email = { emails: new Map() });

/**
 * Send an email through the configured transport, log the attempt, and
 * return the result. If SMTP isn't configured, the send is honestly reported
 * as simulated — the log still captures it so IT can inspect.
 */
export async function sendEmail(input: {
  to: string;
  subject: string;
  body: string;
}): Promise<SentEmail> {
  const result: MailResult = await deliverMail(input);
  const rec: SentEmail = {
    ...input,
    id: makeId("mail"),
    sentAt: new Date().toISOString(),
    delivered: result.ok,
    simulated: result.simulated,
    error: result.error,
    messageId: result.messageId,
  };
  emailStore.emails.set(rec.id, rec);
  return rec;
}

export function getSentEmails(): SentEmail[] {
  return Array.from(emailStore.emails.values()).sort(
    (a, b) => +new Date(b.sentAt) - +new Date(a.sentAt)
  );
}

/** Expose transport status so the UI can warn honestly. */
export { transportStatus };
