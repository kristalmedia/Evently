import type { CatalogItem } from "./inventory-types";
import { LEGACY_INVENTORY_DEPT } from "./inventory-types";

// Seed sections use the legacy section codes so item ids stay stable
// (inv_<slug>_NN); buildSeedCatalog maps each code to its owning
// registered department via LEGACY_INVENTORY_DEPT.
type SeedSection = "SALES_AND_EVENT" | "TECH_OPS" | "CCM_TECH_OPS" | "IT" | "OTHERS";

/**
 * The pre-populated master item list per inventory department. Matches
 * the source spreadsheet the Ops team already uses — item text is kept
 * verbatim so anyone comparing the app to the printed checklist can spot
 * a mismatch immediately.
 *
 * IDs are deterministic (`inv_<deptslug>_<index>`) rather than random so
 * that a booking's tick record can safely reference them across process
 * restarts (the in-memory store rebuilds from these same seeds on boot,
 * so the same id lands on the same item every time).
 */

const SEED: Record<SeedSection, string[]> = {
  // Previously two separate checklists — "Sales" and "Events" — merged
  // Nov 2026 into one shared tracking array under "Sales & Event", kept
  // in the original order (Events items first, then Sales items) so the
  // ops team sees the same ordering they already used on paper. The
  // seed slug (sales_and_event) means ids are new; prior "inv_events_*"
  // and "inv_sales_*" tick records become orphans on next read, which
  // is harmless because the store rebuilds from seed on PM2 restart
  // anyway (per-event tick state is already process-lifetime).
  SALES_AND_EVENT: [
    "Backdrop",
    "Stand banner",
    "Healing chairs",
    "Healing tables",
    "Folding tables",
    "Bean bags",
    "T-shirt rack",
    "T-shirt Hangers",
    "Display stands & foam boards",
    "Tents",
    "Meal allowance",
    "Labour Pick Up Payment",
    "Garbage Bags",
    "Water Bottles",
    "Wet wipes",
    "Internet data (RX)",
    "Internet data (Live Stream)",
    "Internet data (Sales)",
    "Official Receipt",
    "Company Chop",
    "Payment Display",
    "KAOB Folder",
    "Tablet for DJ",
    "Portable WiFi",
    "DJ phone",
    "KRISTAL Shopping Bags",
    "Merch",
    "Sales cash float",
  ],
  TECH_OPS: [
    "Setup",
    "DJ desk cover cloth",
    "Trailer cover cloth",
    "Codec",
    "Indoor DJ Table",
    "Power Extension Roll",
    "Box Storage",
    "DJ Calendar",
    "Toolbox",
    "GWM Bag",
    // "RCA to XLR/Stereo jack" removed (user request).
    // Note: items below shift up one index, so their seedItemId values
    // change. In-memory ticks keyed by the old ids become orphaned on
    // next read; harmless because the store rebuilds from seed on PM2
    // restart anyway (per-event tick state is already process-lifetime).
    "KRISTAL Panel", // was: "Seamless display panels"
    "AIO Desktop",
    "TV",
    "Baby Kruiser",
    "Speaker",
    "Apart FM Tuner",
    "FM Antenna",
    "Antenna cable",
    "Bridge IT",
    "Alanheat Mixer",
    "Roving reporter Units",
  ],
  CCM_TECH_OPS: [
    "Graphical assets for display panels",
  ],
  IT: [
    "4G Routers",
    "Cameras and stands",
    "Camera cables",
    "Laptop",
    "Network cables",
    "Network tools",
  ],
  OTHERS: [
    "Dj Standees",
  ],
};

const DEPT_SLUG: Record<SeedSection, string> = {
  SALES_AND_EVENT: "sales_and_event",
  TECH_OPS: "techops",
  CCM_TECH_OPS: "ccmtechops",
  IT: "it",
  OTHERS: "others",
};

/** Deterministic id — see the module doc comment for why not random. */
export function seedItemId(dept: SeedSection, index: number): string {
  return `inv_${DEPT_SLUG[dept]}_${String(index + 1).padStart(2, "0")}`;
}

/** Build the initial catalog. Called once by the store when it lazy-inits. */
export function buildSeedCatalog(): CatalogItem[] {
  const now = new Date().toISOString();
  const rows: CatalogItem[] = [];
  for (const section of Object.keys(SEED) as SeedSection[]) {
    const dept = LEGACY_INVENTORY_DEPT[section];
    SEED[section].forEach((name, idx) => {
      rows.push({
        id: seedItemId(section, idx),
        dept,
        name,
        isSeed: true,
        // Catalog quantity starts at 0 for every seed row — the
        // department fills these in through the /inventory page as a
        // first-time setup pass. The data wasn't in the source
        // spreadsheet to seed from, so 0 is the safe starting point.
        quantity: 0,
        createdAt: now,
        updatedAt: now,
      });
    });
  }
  return rows;
}
