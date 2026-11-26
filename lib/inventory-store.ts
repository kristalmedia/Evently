import type {
  CatalogItem,
  EventInventoryRecord,
  EventInventoryTick,
  InventoryDept,
} from "./inventory-types";
import { buildSeedCatalog } from "./inventory-seed";
import { query } from "./db";

/**
 * Inventory — PostgreSQL tables `inventory_items` (the department-owned
 * catalog) and `event_inventory` (per-event checklist ticks, keyed by the
 * event key: Magnet EventID, or BookingID when a booking has none).
 *
 * Reads come from a per-process cache loaded at start-up (lib/db-init.ts);
 * every write is awaited against Postgres before the cache changes.
 */

type InventoryCache = {
  catalog: Map<string, CatalogItem>;
  events: Map<string, EventInventoryRecord>;
};

const g = globalThis as unknown as { __kristal_inventory?: InventoryCache };

function state(): InventoryCache {
  if (!g.__kristal_inventory) throw new Error("Evently database not loaded yet (inventory).");
  return g.__kristal_inventory;
}

type ItemRow = {
  id: string;
  department: string;
  name: string;
  description: string | null;
  is_seed: boolean;
  quantity: number;
  created_at: Date;
  updated_at: Date;
};

function rowToItem(r: ItemRow): CatalogItem {
  return {
    id: r.id,
    dept: r.department,
    name: r.name,
    description: r.description ?? undefined,
    isSeed: r.is_seed,
    quantity: r.quantity,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function saveItem(item: CatalogItem): Promise<CatalogItem> {
  await query(
    `INSERT INTO inventory_items (id, department, name, description, is_seed, quantity, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET department = EXCLUDED.department, name = EXCLUDED.name,
       description = EXCLUDED.description, quantity = EXCLUDED.quantity, updated_at = EXCLUDED.updated_at`,
    [item.id, item.dept, item.name, item.description ?? null, item.isSeed, item.quantity, item.createdAt, item.updatedAt],
  );
  state().catalog.set(item.id, item);
  return item;
}

/** Seed the catalog on a brand-new (empty) database. */
export async function seedInventoryIfEmpty(): Promise<void> {
  const [{ n }] = await query<{ n: string }>("SELECT count(*)::text AS n FROM inventory_items");
  if (Number(n) > 0) return;
  for (const item of buildSeedCatalog()) {
    await query(
      `INSERT INTO inventory_items (id, department, name, description, is_seed, quantity, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
      [item.id, item.dept, item.name, item.description ?? null, item.isSeed, item.quantity, item.createdAt, item.updatedAt],
    );
  }
}

/** Load catalog + per-event ticks from Postgres into the read cache. */
export async function loadInventoryFromDb(): Promise<void> {
  const items = await query<ItemRow>("SELECT * FROM inventory_items");
  const ticks = await query<{
    event_key: string;
    apply_all_dates_by_dept: Record<string, boolean>;
    ticks: Record<string, EventInventoryTick>;
    ticks_by_date: Record<string, Record<string, EventInventoryTick>>;
    updated_at: Date;
    updated_by_user_id: string | null;
  }>("SELECT * FROM event_inventory");
  g.__kristal_inventory = {
    catalog: new Map(items.map((r) => [r.id, rowToItem(r)])),
    events: new Map(
      ticks.map((r) => [
        r.event_key,
        {
          eventKey: r.event_key,
          applyAllDatesByDept: r.apply_all_dates_by_dept ?? {},
          ticks: r.ticks ?? {},
          ticksByDate: r.ticks_by_date ?? {},
          updatedAt: new Date(r.updated_at).toISOString(),
          updatedByUserId: r.updated_by_user_id ?? undefined,
        },
      ]),
    ),
  };
}

function makeCustomId(): string {
  return `inv_c_${Math.random().toString(36).slice(2, 10)}`;
}

// ─── Catalog ──────────────────────────────────────────────────────────────

export function listCatalogItems(): CatalogItem[] {
  return Array.from(state().catalog.values());
}

export function getCatalogItem(id: string): CatalogItem | null {
  return state().catalog.get(id) ?? null;
}

export async function addCatalogItem(input: {
  dept: InventoryDept;
  name: string;
  quantity?: number;
}): Promise<CatalogItem> {
  const now = new Date().toISOString();
  return saveItem({
    id: makeCustomId(),
    dept: input.dept,
    name: input.name.trim(),
    isSeed: false,
    quantity: Math.max(0, Math.floor(input.quantity ?? 0)),
    createdAt: now,
    updatedAt: now,
  });
}

export async function deleteCatalogItem(id: string): Promise<boolean> {
  if (!state().catalog.has(id)) return false;
  await query("DELETE FROM inventory_items WHERE id = $1", [id]);
  return state().catalog.delete(id);
}

/** Update any subset of an item's editable fields. Returns the SAME object
 *  reference when nothing changed (callers use that to skip auditing). */
export async function updateCatalogItem(
  id: string,
  patch: { name?: string; description?: string; quantity?: number },
): Promise<CatalogItem | null> {
  const existing = state().catalog.get(id);
  if (!existing) return null;

  const next: CatalogItem = { ...existing };
  let changed = false;

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim().slice(0, 200);
    if (trimmed && trimmed !== existing.name) {
      next.name = trimmed;
      changed = true;
    }
  }
  if (patch.description !== undefined) {
    const nextDescription = patch.description.trim().slice(0, 1000) || undefined;
    if (nextDescription !== existing.description) {
      next.description = nextDescription;
      changed = true;
    }
  }
  if (patch.quantity !== undefined) {
    const q = Number.isFinite(patch.quantity) ? Math.max(0, Math.floor(patch.quantity)) : 0;
    if (q !== existing.quantity) {
      next.quantity = q;
      changed = true;
    }
  }

  if (!changed) return existing;
  next.updatedAt = new Date().toISOString();
  return saveItem(next);
}

/** @deprecated Use updateCatalogItem({ quantity }). */
export function setCatalogItemQuantity(id: string, quantity: number): Promise<CatalogItem | null> {
  return updateCatalogItem(id, { quantity });
}

/** Move ownership of one item to another department. Per-event ticks are
 *  keyed by item id, so they follow the item. */
export async function transferCatalogItem(id: string, toDept: string): Promise<CatalogItem | null> {
  const existing = state().catalog.get(id);
  if (!existing) return null;
  return saveItem({ ...existing, dept: toDept, updatedAt: new Date().toISOString() });
}

/** Cascade a department rename / delete: every item owned by `fromDept`
 *  moves to `toDept`. Returns the number of items moved. */
export async function reassignCatalogDepartment(fromDept: string, toDept: string): Promise<number> {
  const rows = await query<{ id: string }>(
    "UPDATE inventory_items SET department = $2, updated_at = now() WHERE department = $1 RETURNING id",
    [fromDept, toDept],
  );
  const now = new Date().toISOString();
  for (const { id } of rows) {
    const item = state().catalog.get(id);
    if (item) state().catalog.set(id, { ...item, dept: toDept, updatedAt: now });
  }
  return rows.length;
}

// ─── Per-event ticks ──────────────────────────────────────────────────────

/** One event's checklist record (empty, whole-event mode when never touched). */
export function getEventInventory(eventKey: string): EventInventoryRecord {
  return (
    state().events.get(eventKey) ?? {
      eventKey,
      applyAllDatesByDept: {},
      ticks: {},
      ticksByDate: {},
      updatedAt: new Date().toISOString(),
    }
  );
}

function isEmptyTick(t: EventInventoryTick): boolean {
  return !t.required && !t.prepared && !t.atWarehouse && t.quantity === 0;
}

/** Merge item ticks into a sparse listing (empty ticks are dropped). */
function mergeTicks(
  base: Record<string, EventInventoryTick>,
  patch: Record<string, EventInventoryTick>,
): Record<string, EventInventoryTick> {
  const next = { ...base };
  for (const [itemId, tick] of Object.entries(patch)) {
    if (isEmptyTick(tick)) delete next[itemId];
    else next[itemId] = tick;
  }
  return next;
}

/** Save an event's checklist. Every part is optional and merged:
 *   - applyAllDatesByDept: per department, switch between one whole-event
 *     listing and per-day listings (both kept, so switching loses nothing);
 *   - ticks: items in the whole-event listing;
 *   - ticksByDate: items per day (YYYY-MM-DD).
 *  Item ids not in a patch are untouched, so each department only writes
 *  its own items. */
export async function saveEventInventory(input: {
  eventKey: string;
  applyAllDatesByDept?: Record<string, boolean>;
  ticks?: Record<string, EventInventoryTick>;
  ticksByDate?: Record<string, Record<string, EventInventoryTick>>;
  userId: string;
}): Promise<EventInventoryRecord> {
  const current = getEventInventory(input.eventKey);
  const ticksByDate = { ...current.ticksByDate };
  for (const [date, patch] of Object.entries(input.ticksByDate ?? {})) {
    const merged = mergeTicks(ticksByDate[date] ?? {}, patch);
    if (Object.keys(merged).length === 0) delete ticksByDate[date];
    else ticksByDate[date] = merged;
  }
  const next: EventInventoryRecord = {
    eventKey: input.eventKey,
    applyAllDatesByDept: { ...current.applyAllDatesByDept, ...(input.applyAllDatesByDept ?? {}) },
    ticks: mergeTicks(current.ticks, input.ticks ?? {}),
    ticksByDate,
    updatedAt: new Date().toISOString(),
    updatedByUserId: input.userId,
  };
  await query(
    `INSERT INTO event_inventory (event_key, apply_all_dates_by_dept, ticks, ticks_by_date, updated_at, updated_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (event_key) DO UPDATE SET apply_all_dates_by_dept = EXCLUDED.apply_all_dates_by_dept,
       ticks = EXCLUDED.ticks, ticks_by_date = EXCLUDED.ticks_by_date,
       updated_at = EXCLUDED.updated_at, updated_by_user_id = EXCLUDED.updated_by_user_id`,
    [next.eventKey, JSON.stringify(next.applyAllDatesByDept), JSON.stringify(next.ticks), JSON.stringify(next.ticksByDate), next.updatedAt, next.updatedByUserId],
  );
  state().events.set(next.eventKey, next);
  return next;
}

/** Cascade a department rename into every event's per-department tick-box
 *  setting (the listings are keyed by item id, so they need nothing). */
export async function renameInventoryDeptSetting(oldName: string, newName: string): Promise<void> {
  await query(
    `UPDATE event_inventory
       SET apply_all_dates_by_dept = (apply_all_dates_by_dept - $1::text) || jsonb_build_object($2::text, apply_all_dates_by_dept -> $1::text)
     WHERE apply_all_dates_by_dept ? $1::text`,
    [oldName, newName],
  );
  for (const rec of state().events.values()) {
    if (!(oldName in rec.applyAllDatesByDept)) continue;
    const { [oldName]: v, ...rest } = rec.applyAllDatesByDept;
    rec.applyAllDatesByDept = { ...rest, [newName]: v };
  }
}
