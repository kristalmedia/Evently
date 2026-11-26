import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canEditInventoryDept } from "@/lib/inventory-permissions";
import { getCatalogItem, transferCatalogItem } from "@/lib/inventory-store";
import { getDepartmentByName } from "@/lib/org-store";
import { logAudit } from "@/lib/store";

/**
 * POST — "Transfer Asset": move ownership of one catalog item to another
 * registered department. Body: { toDept: string }.
 *
 * Auth: the caller must be able to edit the item's CURRENT department
 * (Super Admin, or an Admin of that department). The destination can be
 * any registered department — handing an asset over doesn't require write
 * access to the receiving department.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const session = await getSession();
  const user = session?.user;
  if (!user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const { itemId } = await params;
  const item = getCatalogItem(itemId);
  if (!item) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
  if (!canEditInventoryDept(user, item.dept)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as { toDept?: unknown };
  const target = typeof body.toDept === "string" ? getDepartmentByName(body.toDept) : null;
  if (!target) {
    return NextResponse.json(
      { error: "Pick a registered department to transfer to." },
      { status: 400 },
    );
  }
  if (target.name === item.dept) {
    return NextResponse.json(
      { error: `"${item.name}" already belongs to ${item.dept}.` },
      { status: 400 },
    );
  }

  const updated = await transferCatalogItem(itemId, target.name);
  await logAudit({
    kind: "STATUS_CHANGED",
    actor: user,
    details: `Inventory: transferred "${item.name}" from ${item.dept} to ${target.name}`,
  });
  return NextResponse.json({ item: updated });
}
