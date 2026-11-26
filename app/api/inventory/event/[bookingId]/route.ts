import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { eventKeyOrError, lockedResponse } from "@/lib/event-lock";
import { isEventLocked, isWritableForApproval } from "@/lib/shadow-events";
import {
  canEditInventoryDept,
  canViewAnyInventoryDept,
  canViewInventory,
} from "@/lib/inventory-permissions";
import {
  getCatalogItem,
  getEventInventory,
  saveEventInventory,
} from "@/lib/inventory-store";
import type { EventInventoryTick } from "@/lib/inventory-types";
import type { User } from "@/lib/types";
import { logAudit } from "@/lib/store";

type Listing = Record<string, EventInventoryTick>;

/** Keep only ticks for items in departments the user may see. */
function visibleOnly(user: User | undefined, listing: Listing): Listing {
  const out: Listing = {};
  for (const [itemId, tick] of Object.entries(listing)) {
    const item = getCatalogItem(itemId);
    if (item && canViewInventory(user, item.dept)) out[itemId] = tick;
  }
  return out;
}

/**
 * GET — the event's inventory checklist (whole-event listing, per-day
 * listings and the "apply to all dates" flag), filtered to departments the
 * caller may see.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ bookingId: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!canViewAnyInventoryDept(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { bookingId } = await params;
  const resolved = await eventKeyOrError(bookingId);
  if (resolved.error) return resolved.error;
  const record = getEventInventory(resolved.eventKey);
  const ticksByDate: Record<string, Listing> = {};
  for (const [date, listing] of Object.entries(record.ticksByDate)) {
    ticksByDate[date] = visibleOnly(user, listing);
  }
  return NextResponse.json({
    record: { ...record, ticks: visibleOnly(user, record.ticks), ticksByDate },
  });
}

function isTick(v: unknown): v is EventInventoryTick {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  return (
    typeof t.required === "boolean" &&
    typeof t.prepared === "boolean" &&
    typeof t.atWarehouse === "boolean" &&
    typeof t.quantity === "number" &&
    Number.isFinite(t.quantity) &&
    t.quantity >= 0
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * PUT — save the event's checklist. Body (every part optional):
 *   {
 *     applyAllDatesByDept?: Record<department, boolean>, // per-department "Apply inventory listing to all dates"
 *     ticks?: Record<itemId, Tick>,               // whole-event listing
 *     ticksByDate?: Record<"YYYY-MM-DD", Record<itemId, Tick>>  // per-day listings
 *   }
 * Items the caller can't edit (other departments) are dropped, and a
 * department's tick box can only be changed by someone who can edit that
 * department. The approval workflow locks every write while the event is
 * submitted / approved, and while Pending Resolve allows only the
 * departments whose inventory an approver sent back.
 */
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ bookingId: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const { bookingId } = await params;
  const resolved = await eventKeyOrError(bookingId);
  if (resolved.error) return resolved.error;
  const eventKey = resolved.eventKey;
  // Fully locked (submitted / approved) → 423. While Pending Resolve only
  // the departments whose inventory was sent back can write (checked per
  // item below).
  if (isEventLocked(eventKey)) return lockedResponse(eventKey)!;
  const deptWritable = (dept: string) =>
    canEditInventoryDept(user, dept) &&
    isWritableForApproval(eventKey, { kind: "inventory", dept });

  const body = (await req.json().catch(() => ({}))) as {
    applyAllDatesByDept?: unknown;
    ticks?: unknown;
    ticksByDate?: unknown;
  };

  const rejected: string[] = [];
  let count = 0;
  const authorize = (raw: unknown): Listing => {
    const out: Listing = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [itemId, tick] of Object.entries(raw as Record<string, unknown>)) {
      const item = getCatalogItem(itemId);
      if (!isTick(tick) || !item || !deptWritable(item.dept)) {
        rejected.push(itemId);
        continue;
      }
      out[itemId] = tick;
      count += 1;
    }
    return out;
  };

  const ticks = authorize(body.ticks);
  const ticksByDate: Record<string, Listing> = {};
  if (body.ticksByDate && typeof body.ticksByDate === "object") {
    for (const [date, listing] of Object.entries(body.ticksByDate as Record<string, unknown>)) {
      if (!DATE_RE.test(date)) {
        return NextResponse.json({ error: `Invalid date "${date}" (expected YYYY-MM-DD).` }, { status: 400 });
      }
      ticksByDate[date] = authorize(listing);
    }
  }

  const applyAllDatesByDept: Record<string, boolean> = {};
  if (body.applyAllDatesByDept && typeof body.applyAllDatesByDept === "object") {
    for (const [dept, value] of Object.entries(body.applyAllDatesByDept as Record<string, unknown>)) {
      if (typeof value !== "boolean" || !deptWritable(dept)) continue;
      applyAllDatesByDept[dept] = value;
    }
  }
  const flagCount = Object.keys(applyAllDatesByDept).length;

  if (count === 0 && flagCount === 0) {
    return NextResponse.json(
      { error: "Nothing to save — no ticks matched an item you're allowed to edit.", rejected },
      { status: 403 },
    );
  }

  const updated = await saveEventInventory({
    eventKey,
    applyAllDatesByDept,
    ticks,
    ticksByDate,
    userId: user.id,
  });
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user,
    eventId: bookingId,
    details: `Inventory checklist updated (${count} item entries` + (flagCount ? `; listing mode: ${Object.entries(applyAllDatesByDept).map(([d, v]) => `${d}=${v ? "all dates" : "per date"}`).join(", ")}` : "") + ")",
  });
  return NextResponse.json({ record: updated, rejected });
}
