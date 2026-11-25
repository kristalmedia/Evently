import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { requireSession } from "@/lib/auth";
import {
  canEditInventoryDept,
  canViewAnyInventoryDept,
  visibleInventoryDeptsForUser,
} from "@/lib/inventory-permissions";
import { listCatalogItems } from "@/lib/inventory-store";
import { orderedDepartmentNames } from "@/lib/org-store";
import { isAdmin } from "@/lib/permissions";
import { InventoryCatalogView } from "@/components/inventory/catalog-view";

export default async function InventoryPage() {
  const { user } = await requireSession();
  if (!canViewAnyInventoryDept(user)) redirect("/dashboard");

  // One section per registered department the user may see (Admins: their
  // own department only; Super Admin: all, editable; Manager/Viewer: all,
  // read-only). Edit rights are computed here, server-side, and the API
  // enforces the same rule.
  const visible = visibleInventoryDeptsForUser(user);
  const sections = visible.map((dept) => ({
    dept,
    canEdit: canEditInventoryDept(user, dept),
  }));
  const visibleSet = new Set(visible);
  const items = listCatalogItems().filter((item) => visibleSet.has(item.dept));

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Inventory"
        title="Department inventory catalog"
        description={
          isAdmin(user)
            ? `The master item list for ${user.department}. Per-event checklists (Required / Quantity / Prepared / Warehouse) are ticked inside each event's own page.`
            : "The master item list per department. Per-event checklists (Required / Quantity / Prepared / Warehouse) are ticked inside each event's own page."
        }
      />
      <InventoryCatalogView
        items={items}
        sections={sections}
        departments={orderedDepartmentNames()}
      />
    </div>
  );
}
