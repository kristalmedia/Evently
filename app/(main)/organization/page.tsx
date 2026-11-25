import { redirect } from "next/navigation";
import { Building2 } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listDepartments, listRoles } from "@/lib/org-store";
import { OrganizationTabs } from "@/components/organization/organization-tabs";

export default async function OrganizationPage() {
  const { user } = await requireSession();
  // Every rule role can VIEW; only Super Admin (users.manage) can change.
  if (!can(user, "org.view")) redirect("/dashboard");
  const canManage = can(user, "users.manage");

  const departments = listDepartments();
  const roles = listRoles();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="IT Administration"
        title="Organization"
        description={
          canManage
            ? "Departments and roles that Evently assigns users to. Every department gets its own roster card and Inventory section."
            : "Departments and roles that Evently assigns users to (read-only)."
        }
      />
      <OrganizationTabs
        initialDepartments={departments}
        initialRoles={roles}
        canManage={canManage}
      />
    </div>
  );
}
