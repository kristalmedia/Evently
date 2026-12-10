import { Pool, type PoolClient, type QueryResultRow } from "pg";

/**
 * PostgreSQL access for Evently.
 *
 * Postgres is the source of truth for everything Evently owns: users,
 * departments, roles, inventory, per-event inventory ticks, per-event
 * "shadow" records (rosters, HR, approval, Sales blocks), the audit log and
 * Better Auth's sign-in tables. The Google Sheet stays the source of truth
 * for bookings / clients / events.
 *
 * Every write goes to Postgres and is awaited before the API responds. The
 * stores keep a per-process read cache (loaded from Postgres at start-up in
 * lib/db-init.ts) so the many synchronous read helpers keep working — which
 * means Evently must run as ONE server process (pm2 fork mode, 1 instance).
 *
 * Connection: DATABASE_URL, e.g.
 *   postgres://evently:secret@localhost:5432/evently
 */

const g = globalThis as unknown as { __kristal_pg_pool?: Pool };

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Evently stores its data in PostgreSQL — set DATABASE_URL in .env.local (see .env.local.example).",
    );
  }
  return url;
}

/** Shared pool. Constructing it never connects (and never throws), so
 *  modules can create it at import time — including during `next build`.
 *  The first query fails clearly if DATABASE_URL is missing. */
export function pool(): Pool {
  if (!g.__kristal_pg_pool) {
    const url = process.env.DATABASE_URL?.trim() || undefined;
    g.__kristal_pg_pool = new Pool({
      connectionString: url,
      max: Number(process.env.DATABASE_POOL_MAX ?? 10),
      ssl: url && /sslmode=require/i.test(url) ? { rejectUnauthorized: false } : undefined,
    });
  }
  return g.__kristal_pg_pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  databaseUrl(); // clear error when DATABASE_URL is missing
  const res = await pool().query<T>(text, params as never[]);
  return res.rows;
}

/** Run `fn` inside a transaction; rolls back on any thrown error. */
export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Evently schema. Versioned: each entry runs once, recorded in
 * evently_schema_migrations. Append new entries; never edit old ones.
 * (Better Auth's own tables are created by its migrator — lib/db-init.ts.)
 */
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
      CREATE TABLE departments (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        builtin     BOOLEAN NOT NULL DEFAULT FALSE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX departments_name_ci ON departments (lower(name));

      CREATE TABLE roles (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        label       TEXT NOT NULL,
        builtin     BOOLEAN NOT NULL DEFAULT FALSE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      -- One row per Evently user. Key fields are real columns (queried,
      -- constrained); the full record is kept in "data" so optional
      -- profile fields don't need a schema change each time.
      CREATE TABLE users (
        id          TEXT PRIMARY KEY,
        email       TEXT NOT NULL,
        full_name   TEXT NOT NULL,
        department  TEXT NOT NULL,
        role        TEXT NOT NULL,
        status      TEXT NOT NULL,
        data        JSONB NOT NULL,
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX users_email_ci ON users (lower(email));

      CREATE TABLE inventory_items (
        id           TEXT PRIMARY KEY,
        department   TEXT NOT NULL,
        name         TEXT NOT NULL,
        description  TEXT,
        is_seed      BOOLEAN NOT NULL DEFAULT FALSE,
        quantity     INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX inventory_items_department ON inventory_items (department);

      -- Per-event inventory checklist ticks, keyed by event key (Magnet
      -- EventID, or BookingID for bookings without one).
      CREATE TABLE event_inventory (
        event_key           TEXT PRIMARY KEY,
        ticks               JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_by_user_id  TEXT
      );

      -- Evently-side state layered on a Sheet event: department rosters,
      -- HR meal ticks / OT, Sales blocks, inventory dates, approval lock.
      CREATE TABLE event_records (
        event_key       TEXT PRIMARY KEY,
        evently_status  TEXT NOT NULL,
        approved        BOOLEAN NOT NULL DEFAULT FALSE,
        data            JSONB NOT NULL,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE audit_log (
        id              TEXT PRIMARY KEY,
        kind            TEXT NOT NULL,
        actor_user_id   TEXT,
        actor_email     TEXT,
        actor_name      TEXT,
        event_id        TEXT,
        event_ref_no    TEXT,
        target_user_id  TEXT,
        details         TEXT,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX audit_log_created_at ON audit_log (created_at DESC);
    `,
  },
  {
    // Per-event inventory checklist by date: apply_all_dates = one listing
    // for the whole event (uses "ticks"); otherwise one listing per event
    // day in ticks_by_date { "YYYY-MM-DD": { itemId: tick } }. Both are
    // kept, so switching modes never loses entries.
    id: 2,
    sql: `
      ALTER TABLE event_inventory
        ADD COLUMN apply_all_dates BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN ticks_by_date JSONB NOT NULL DEFAULT '{}'::jsonb;
    `,
  },
  {
    // "Apply inventory listing to all dates" is per DEPARTMENT, not per
    // event: { "<Department name>": true|false }. A department missing from
    // the map defaults to true (one whole-event listing).
    id: 3,
    sql: `
      ALTER TABLE event_inventory
        ADD COLUMN apply_all_dates_by_dept JSONB NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE event_inventory DROP COLUMN apply_all_dates;
    `,
  },
  {
    // "Unassigned" is no longer a department. Remove it where nothing uses
    // it (a copy still holding users or assets stays as a normal,
    // deletable department). No department is built-in any more.
    id: 4,
    sql: `
      DELETE FROM departments d
       WHERE lower(d.name) = 'unassigned'
         AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.department) = lower(d.name))
         AND NOT EXISTS (SELECT 1 FROM inventory_items i WHERE lower(i.department) = lower(d.name));
      UPDATE departments SET builtin = FALSE;
    `,
  },
  {
    // MANAGER was replaced by FIRST_APPROVER + SECOND_APPROVER: existing
    // Managers become First Approvers and the MANAGER role row is removed
    // (the startup invariants add the two approver roles). In-app
    // notifications are now persisted (two-stage approval workflow).
    id: 5,
    sql: `
      UPDATE users
         SET role = 'FIRST_APPROVER',
             data = jsonb_set(data, '{role}', '"FIRST_APPROVER"'::jsonb),
             updated_at = now()
       WHERE role = 'MANAGER';
      DELETE FROM roles WHERE name = 'MANAGER';

      CREATE TABLE notifications (
        id                 TEXT PRIMARY KEY,
        recipient_user_id  TEXT NOT NULL,
        data               JSONB NOT NULL,
        created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX notifications_recipient ON notifications (recipient_user_id, created_at DESC);
    `,
  },
  {
    // Settings → Notifications (who gets each alert, email on/off) and the
    // Magnet events Evently has already seen, for "New event created".
    id: 6,
    sql: `
      CREATE TABLE app_settings (
        key         TEXT PRIMARY KEY,
        data        JSONB NOT NULL,
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE seen_magnet_events (
        event_id       TEXT PRIMARY KEY,
        first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `,
  },
];
