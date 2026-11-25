import { redirect } from "next/navigation";
import { Building2 } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listDepartments, listRoles } from "@/lib/org-store";
import { OrganizationTabs } from "@/components/organization/organization-tabs";

export default async function OrganizationPage() {
  const { user } = await requireSession();
  // Same gate as the Users page — IT admin only.
  if (!can(user, "users.manage")) redirect("/dashboard");

  const departments = listDepartments();
  const roles = listRoles();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="IT Administration"
        title="Organization"
        description="Departments and roles that Evently assigns users to. Delete, rename, and add to either list; the Users page picker reads from this one."
      />
      <OrganizationTabs
        initialDepartments={departments}
        initialRoles={roles}
      />
    </div>
  );
}
