/**
 * Types for the department-scoped inventory feature.
 *
 *   - CatalogItem  — master item list. Each item is OWNED by one registered
 *                    department (CatalogItem.dept = the Department NAME from
 *                    the Organization page). Every registered department has
 *                    its own section on /inventory and on each event's
 *                    Inventory checklist. Ownership moves via "Transfer Asset".
 *   - EventInventoryTick / EventInventoryRecord — per-event ticks for one
 *                    booking, keyed by CatalogItem.id.
 */

/** A registered Department name (e.g. "Sales", "Technical"). Kept as an
 *  alias so older signatures still read naturally. */
export type InventoryDept = string;

/** Pre-Nov-2026 inventory sections → the registered department that now
 *  owns those assets. Used only to migrate existing data on load. */
export const LEGACY_INVENTORY_DEPT: Record<string, string> = {
  SALES_AND_EVENT: "Sales",
  TECH_OPS: "Technical",
  CCM_TECH_OPS: "CCM",
  IT: "IT",
  // "Unassigned" no longer exists; its seed asset (DJ Standees) belongs
  // to CCM, matching where it was transferred on the live data.
  OTHERS: "CCM",
};

export interface CatalogItem {
  id: string;
  /** Owning department name. */
  dept: InventoryDept;
  name: string;
  description?: string;
  isSeed: boolean;
  /** Department-wide stock count (not per-event). */
  quantity: number;
  createdAt: string;
  updatedAt: string;
}

export interface EventInventoryTick {
  required: boolean;
  quantity: number;
  prepared: boolean;
  atWarehouse: boolean;
}

export interface EventInventoryRecord {
  /** Magnet EventID, or the BookingID when a booking has no EventID. */
  eventKey: string;
  /** "Apply inventory listing to all dates", per department name:
   *  true = one listing for the whole event (`ticks`); false = one listing
   *  per event day (`ticksByDate`). Missing department = true. Both
   *  listings are stored, so switching never loses data. */
  applyAllDatesByDept: Record<string, boolean>;
  /** Whole-event listing. Sparse — only non-default items are present. */
  ticks: Record<string, EventInventoryTick>;
  /** Per-day listings, keyed YYYY-MM-DD, each sparse like `ticks`. */
  ticksByDate: Record<string, Record<string, EventInventoryTick>>;
  updatedAt: string;
  updatedByUserId?: string;
}

/** Effective tick-box value for one department (default: ticked). */
export function appliesToAllDates(
  record: Pick<EventInventoryRecord, "applyAllDatesByDept">,
  dept: string,
): boolean {
  return record.applyAllDatesByDept[dept] ?? true;
}

export const EMPTY_TICK: EventInventoryTick = {
  required: false,
  quantity: 0,
  prepared: false,
  atWarehouse: false,
};
