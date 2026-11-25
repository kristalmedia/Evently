import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { UserManagementTable } from "@/components/users/user-management-table";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getAllUsers } from "@/lib/store";
import { listDepartments, listRoles } from "@/lib/org-store";

export default async function UsersPage() {
  const { user } = await requireSession();
  // Every rule role can view the directory; only Super Admin manages it.
  if (!can(user, "users.view")) redirect("/dashboard");
  const canManage = can(user, "users.manage");

  const users = getAllUsers();
  // Dynamic lists for the Department + Role pickers. See
  // /organization for the CRUD surface that drives these.
  const departments = listDepartments();
  const roles = listRoles();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="IT Administration"
        title="User management"
        description={
          canManage
            ? "All Kristal Media staff with system access. Add new users to invite them via email — they'll appear as Invited until they set up their password."
            : "All Kristal Media staff with system access (read-only)."
        }
      />
      <UserManagementTable
        initialUsers={users}
        departments={departments}
        roles={roles}
        canManage={canManage}
      />
    </div>
  );
}
