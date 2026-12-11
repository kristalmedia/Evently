import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getMigrations } from "better-auth/db/migration";
import { MIGRATIONS, databaseUrl, pool, query, tx } from "./db";
import { authOptions } from "./better-auth";
import { SEED_USERS } from "./mock-data";
import type { User } from "./types";
import type { CatalogItem, EventInventoryRecord } from "./inventory-types";
import { LEGACY_INVENTORY_DEPT } from "./inventory-types";
import type { ShadowEventRecord } from "./shadow-events-types";
import { ensureOrgInvariants, loadOrgFromDb } from "./org-store";
import { loadNotificationsFromDb, loadUsersFromDb } from "./store";
import { loadInventoryFromDb, seedInventoryIfEmpty } from "./inventory-store";
import { loadEventRecordsFromDb } from "./shadow-events";
import { loadNotificationRulesFromDb } from "./notification-settings";
import { loadSystemSettingsFromDb } from "./system-settings";

/**
 * Start-up for the PostgreSQL store. Runs once per server process (from
 * instrumentation.ts, and defensively from getSession):
 *
 *   1. Apply Evently's schema migrations (lib/db.ts → MIGRATIONS).
 *   2. Create / upgrade Better Auth's sign-in tables with its own migrator.
 *   3. First run only (table empty): import the data Evently kept in
 *      .data/*.json before Postgres (users, departments/roles, inventory,
 *      rosters, sign-in sessions), or seed defaults when there is none.
 *   4. Load the read caches.
 *
 * An advisory lock serialises the schema migrations; the import steps are
 * idempotent (only-when-empty, ON CONFLICT DO NOTHING).
 */

const LEGACY_DIR = process.env.EVENTLY_DATA_DIR?.trim() || ".data";

const g = globalThis as unknown as { __kristal_db_ready?: Promise<void> };

export function ensureDbReady(): Promise<void> {
  if (!g.__kristal_db_ready) {
    g.__kristal_db_ready = init().catch((e) => {
      // Let the next request retry instead of caching the failure forever.
      g.__kristal_db_ready = undefined;
      throw e;
    });
  }
  return g.__kristal_db_ready;
}

async function init(): Promise<void> {
  databaseUrl();
  const client = await pool().connect();
  try {
    await client.query("SELECT pg_advisory_lock(727001)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS evently_schema_migrations (id INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const done = new Set(
      (await client.query<{ id: number }>("SELECT id FROM evently_schema_migrations")).rows.map((r) => r.id),
    );
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query("INSERT INTO evently_schema_migrations (id) VALUES ($1)", [m.id]);
        await client.query("COMMIT");
        console.log(`[db] applied Evently migration ${m.id}`);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      }
    }

  } finally {
    await client.query("SELECT pg_advisory_unlock(727001)").catch(() => {});
    client.release();
  }

  // Better Auth tables, then the first-run import. Every import statement
  // is idempotent (ON CONFLICT DO NOTHING / only-when-empty).
  const { runMigrations } = await getMigrations(authOptions());
  await runMigrations();
  await importOrSeed();

  await Promise.all([loadUsersFromDb(), loadOrgFromDb(), loadInventoryFromDb(), loadEventRecordsFromDb(), loadNotificationsFromDb(), loadNotificationRulesFromDb(), loadSystemSettingsFromDb()]);
}

// ─── First-run import / seed ───────────────────────────────────────────────

function readLegacy<T>(name: string): T | null {
  try {
    const p = join(LEGACY_DIR, `${name}.json`);
    if (!existsSync(p)) return null;
    const raw = readFileSync(p, "utf8");
    return raw.trim() ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function isEmpty(table: string): Promise<boolean> {
  const [{ n }] = await query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
  return Number(n) === 0;
}

/** BookingID → event key (EventID) map, for importing records that were
 *  keyed per booking. Best effort: without the Sheet, keys stay as-is. */
async function bookingToEventKey(): Promise<Map<string, string>> {
  try {
    const { getKotgBookingsWithClients } = await import("./google-sheets");
    const all = await getKotgBookingsWithClients();
    return new Map(all.map((b) => [b.booking.BookingID, b.booking.EventID?.trim() || b.booking.BookingID]));
  } catch {
    return new Map();
  }
}

function hasData(r: ShadowEventRecord): boolean {
  return (
    Object.values(r.rosterByDept ?? {}).some((b) => !!b && (b.slots.length > 0 || b.staff.length > 0)) ||
    Object.keys(r.hr?.mealTicks ?? {}).length > 0 ||
    (r.hr?.overtime?.length ?? 0) > 0 ||
    !!r.approval || !!r.authorityApproval || !!r.games || !!r.inventoryDates
  );
}

async function importOrSeed(): Promise<void> {
  // Users
  if (await isEmpty("users")) {
    const legacy = readLegacy<User[]>("users");
    const list = Array.isArray(legacy) && legacy.length > 0 ? legacy : SEED_USERS;
    await tx(async (c) => {
      for (const u of list) {
        await c.query(
          `INSERT INTO users (id, email, full_name, department, role, status, data)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
          [u.id, u.email, u.fullName, u.department, u.role, u.status, JSON.stringify(u)],
        );
      }
    });
    console.log(`[db] users: ${legacy?.length ? `imported ${list.length} from ${LEGACY_DIR}/users.json` : `seeded ${list.length}`}`);
  }

  // Departments + roles
  if ((await isEmpty("departments")) && (await isEmpty("roles"))) {
    const legacy = readLegacy<{
      departments?: { id: string; name: string; builtin?: boolean; createdAt: string }[];
      roles?: { id: string; name: string; label: string; builtin?: boolean; createdAt: string }[];
    }>("org");
    if (legacy?.departments?.length || legacy?.roles?.length) {
      await tx(async (c) => {
        for (const d of legacy.departments ?? []) {
          await c.query(
            "INSERT INTO departments (id, name, builtin, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
            [d.id, d.name, !!d.builtin, d.createdAt],
          );
        }
        for (const r of legacy.roles ?? []) {
          await c.query(
            "INSERT INTO roles (id, name, label, builtin, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
            [r.id, r.name, r.label, !!r.builtin, r.createdAt],
          );
        }
      });
      console.log(`[db] organization: imported from ${LEGACY_DIR}/org.json`);
    }
  }
  await ensureOrgInvariants();

  // Inventory catalog + per-event ticks, and event records (rosters etc.)
  const needInventory = await isEmpty("inventory_items");
  const needTicks = await isEmpty("event_inventory");
  const needRecords = await isEmpty("event_records");
  const legacyInv = needInventory || needTicks
    ? readLegacy<{ catalog?: CatalogItem[]; events?: (EventInventoryRecord & { bookingId?: string })[] }>("inventory")
    : null;
  const legacyShadow = needRecords ? readLegacy<(ShadowEventRecord & { bookingId?: string })[]>("shadow-events") : null;
  const needKeyMap =
    (legacyInv?.events?.length ?? 0) > 0 || (Array.isArray(legacyShadow) && legacyShadow.some(hasData));
  const keyMap = needKeyMap ? await bookingToEventKey() : new Map<string, string>();

  if (needInventory) {
    if (legacyInv?.catalog?.length) {
      await tx(async (c) => {
        for (const it of legacyInv.catalog!) {
          const dept = LEGACY_INVENTORY_DEPT[it.dept] ?? it.dept;
          await c.query(
            `INSERT INTO inventory_items (id, department, name, description, is_seed, quantity, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
            [it.id, dept, it.name, it.description ?? null, !!it.isSeed, Math.max(0, it.quantity | 0), it.createdAt, it.updatedAt],
          );
        }
      });
      console.log(`[db] inventory: imported ${legacyInv.catalog.length} items from ${LEGACY_DIR}/inventory.json`);
    } else {
      await seedInventoryIfEmpty();
      console.log("[db] inventory: seeded default catalog");
    }
  }

  if (needTicks && legacyInv?.events?.length) {
    const merged = new Map<string, EventInventoryRecord>();
    for (const r of legacyInv.events) {
      const oldKey = r.eventKey ?? r.bookingId ?? "";
      if (!oldKey || Object.keys(r.ticks ?? {}).length === 0) continue;
      const key = keyMap.get(oldKey) ?? oldKey;
      const prev = merged.get(key);
      merged.set(key, {
        eventKey: key,
        applyAllDatesByDept: {},
        ticks: { ...(prev?.ticks ?? {}), ...r.ticks },
        ticksByDate: {},
        updatedAt: r.updatedAt,
        updatedByUserId: r.updatedByUserId,
      });
    }
    for (const r of merged.values()) {
      await query(
        "INSERT INTO event_inventory (event_key, ticks, updated_at, updated_by_user_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [r.eventKey, JSON.stringify(r.ticks), r.updatedAt, r.updatedByUserId ?? null],
      );
    }
    if (merged.size) console.log(`[db] event checklists: imported ${merged.size}`);
  }

  if (needRecords && Array.isArray(legacyShadow)) {
    const merged = new Map<string, ShadowEventRecord>();
    for (const raw of legacyShadow) {
      if (!hasData(raw)) continue;
      const oldKey = raw.eventKey ?? raw.bookingId ?? "";
      const key = keyMap.get(oldKey) ?? oldKey;
      const { bookingId: _drop, ...rest } = raw;
      const rec: ShadowEventRecord = { ...rest, eventKey: key };
      const prev = merged.get(key);
      // Several bookings of one event: keep every department's roster.
      merged.set(key, prev ? { ...prev, ...rec, rosterByDept: { ...prev.rosterByDept, ...rec.rosterByDept } } : rec);
    }
    for (const r of merged.values()) {
      await query(
        `INSERT INTO event_records (event_key, evently_status, approved, data, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [r.eventKey, r.eventlyStatus, r.approval?.approved === true, JSON.stringify(r), r.createdAt, r.updatedAt],
      );
    }
    if (merged.size) console.log(`[db] event records: imported ${merged.size}`);
  }

  await importLegacyAuth();
}

/** Carry existing Microsoft sign-ins over from the old JSON file so nobody
 *  is logged out by the switch. Columns are matched against the live tables
 *  (Better Auth owns their exact shape). */
async function importLegacyAuth(): Promise<void> {
  if (!(await isEmpty(`"user"`))) return;
  const legacyPath = process.env.AUTH_SESSION_DB_PATH || join(LEGACY_DIR, "better-auth.json");
  if (!existsSync(legacyPath)) return;
  let data: Record<string, Record<string, unknown>[]>;
  try {
    data = JSON.parse(readFileSync(legacyPath, "utf8"));
  } catch {
    return;
  }
  let imported = 0;
  for (const table of ["user", "account", "session", "verification"]) {
    const rows = data[table];
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const cols = new Set(
      (
        await query<{ column_name: string }>(
          "SELECT column_name FROM information_schema.columns WHERE table_name = $1",
          [table],
        )
      ).map((r) => r.column_name),
    );
    for (const row of rows) {
      const keys = Object.keys(row).filter((k) => cols.has(k));
      if (keys.length === 0) continue;
      await query(
        `INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(", ")})
         VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT DO NOTHING`,
        keys.map((k) => row[k]),
      );
      imported += 1;
    }
  }
  if (imported) console.log(`[db] sign-in data: imported ${imported} rows from ${legacyPath}`);
}
