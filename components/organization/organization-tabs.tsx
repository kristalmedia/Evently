"use client";

import { useState } from "react";
import {
  Building2,
  Check,
  Lock,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiPath } from "@/lib/api-path";
import type { DepartmentRecord, RoleRecord } from "@/lib/org-store";

/** Shape returned by both DELETE endpoints — surfaced in the confirm
 *  dialog's success toast so IT sees how many users were affected. */
interface DeleteResult {
  ok: boolean;
  usersAffected: number;
}

interface PendingDelete {
  kind: "department" | "role";
  id: string;
  name: string;
}

export function OrganizationTabs({
  initialDepartments,
  initialRoles,
}: {
  initialDepartments: DepartmentRecord[];
  initialRoles: RoleRecord[];
}) {
  const [departments, setDepartments] = useState<DepartmentRecord[]>(initialDepartments);
  const [roles, setRoles] = useState<RoleRecord[]>(initialRoles);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const path =
        pendingDelete.kind === "department"
          ? `/api/org/departments/${pendingDelete.id}`
          : `/api/org/roles/${pendingDelete.id}`;
      const res = await fetch(apiPath(path), { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Delete failed (${res.status})`);
      }
      const data = (await res.json()) as DeleteResult;
      if (pendingDelete.kind === "department") {
        setDepartments((list) => list.filter((d) => d.id !== pendingDelete.id));
      } else {
        setRoles((list) => list.filter((r) => r.id !== pendingDelete.id));
      }
      toast.success(
        data.usersAffected > 0
          ? `Deleted "${pendingDelete.name}" — ${data.usersAffected} user${data.usersAffected === 1 ? "" : "s"} still carried this as an assignment. Update them on the Users page.`
          : `Deleted "${pendingDelete.name}".`,
        { duration: data.usersAffected > 0 ? 7_000 : 3_000 },
      );
      setPendingDelete(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Tabs defaultValue="departments" className="space-y-4">
        <TabsList>
          <TabsTrigger value="departments" className="gap-2">
            <Building2 className="h-3.5 w-3.5" />
            Departments
          </TabsTrigger>
          <TabsTrigger value="roles" className="gap-2">
            <ShieldCheck className="h-3.5 w-3.5" />
            Roles
          </TabsTrigger>
        </TabsList>

        <TabsContent value="departments">
          <DepartmentsTab
            departments={departments}
            setDepartments={setDepartments}
            onDelete={(dept) =>
              setPendingDelete({ kind: "department", id: dept.id, name: dept.name })
            }
          />
        </TabsContent>

        <TabsContent value="roles">
          <RolesTab
            roles={roles}
            setRoles={setRoles}
            onDelete={(role) =>
              setPendingDelete({ kind: "role", id: role.id, name: role.name })
            }
          />
        </TabsContent>
      </Tabs>

      <Dialog
        open={!!pendingDelete}
        onOpenChange={(open) => !open && !deleting && setPendingDelete(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Delete {pendingDelete?.kind} &ldquo;{pendingDelete?.name}&rdquo;?
            </DialogTitle>
            <DialogDescription>
              {pendingDelete?.kind === "role"
                ? "The role will disappear from the Users dropdown. Users currently holding this role keep the assignment until you change it manually — the role string just stops resolving to a label."
                : "The department will disappear from the Users dropdown. Users currently assigned to this department keep the string until you move them to another one manually."}
              <br />
              <br />
              This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setPendingDelete(null)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDelete}
              disabled={deleting}
              className="gap-2"
            >
              <Trash2 className="h-4 w-4" />
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ─── Departments tab ──────────────────────────────────────────────────────

function DepartmentsTab({
  departments,
  setDepartments,
  onDelete,
}: {
  departments: DepartmentRecord[];
  setDepartments: React.Dispatch<React.SetStateAction<DepartmentRecord[]>>;
  onDelete: (d: DepartmentRecord) => void;
}) {
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [busy, setBusy] = useState(false);

  async function addNew() {
    const trimmed = newName.trim();
    if (trimmed.length < 2) {
      toast.error("Department name must be at least 2 characters.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(apiPath("/api/org/departments"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Add failed (${res.status})`);
      }
      const { department } = (await res.json()) as { department: DepartmentRecord };
      setDepartments((list) =>
        [...list, department].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setNewName("");
      toast.success(`Added "${department.name}".`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveRename(id: string) {
    const trimmed = editValue.trim();
    if (trimmed.length < 2) {
      toast.error("Department name must be at least 2 characters.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(apiPath(`/api/org/departments/${id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Rename failed (${res.status})`);
      }
      const { department } = (await res.json()) as { department: DepartmentRecord };
      setDepartments((list) =>
        list
          .map((d) => (d.id === id ? department : d))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
      setEditingId(null);
      setEditValue("");
      toast.success(`Renamed to "${department.name}".`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <Building2 className="h-4 w-4 text-accent" />
          Departments ({departments.length})
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Add row */}
        <div className="flex gap-2">
          <Input
            placeholder="New department name…"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addNew();
            }}
            maxLength={60}
          />
          <Button onClick={addNew} disabled={busy} className="gap-1.5">
            <Plus className="h-4 w-4" />
            Add
          </Button>
        </div>

        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="w-[160px] text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {departments.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>
                    {editingId === d.id ? (
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename(d.id);
                          if (e.key === "Escape") setEditingId(null);
                        }}
                        maxLength={60}
                        autoFocus
                        className="h-8"
                      />
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{d.name}</span>
                        {d.builtin && (
                          <Badge variant="muted" className="gap-1 text-[0.65rem]">
                            <Lock className="h-2.5 w-2.5" />
                            Built-in
                          </Badge>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {editingId === d.id ? (
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1"
                          onClick={() => saveRename(d.id)}
                          disabled={busy}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Save
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setEditingId(null)}
                          disabled={busy}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={d.builtin}
                          onClick={() => {
                            setEditingId(d.id);
                            setEditValue(d.name);
                          }}
                          title={d.builtin ? "Built-in departments can't be renamed" : "Rename"}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={d.builtin}
                          onClick={() => onDelete(d)}
                          title={d.builtin ? "Built-in departments can't be deleted" : "Delete"}
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Roles tab ────────────────────────────────────────────────────────────

function RolesTab({
  roles,
  setRoles,
  onDelete,
}: {
  roles: RoleRecord[];
  setRoles: React.Dispatch<React.SetStateAction<RoleRecord[]>>;
  onDelete: (r: RoleRecord) => void;
}) {
  const [newName, setNewName] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editLabel, setEditLabel] = useState("");
  const [busy, setBusy] = useState(false);

  async function addNew() {
    const name = newName.trim();
    const label = newLabel.trim();
    if (!/^[A-Z][A-Z0-9_]*$/.test(name) || name.length < 2) {
      toast.error(
        "Role name must be UPPER_SNAKE_CASE, 2–40 chars (e.g. SUPERVISOR).",
      );
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(apiPath("/api/org/roles"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, label: label || undefined }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Add failed (${res.status})`);
      }
      const { role } = (await res.json()) as { role: RoleRecord };
      setRoles((list) => [...list, role]);
      setNewName("");
      setNewLabel("");
      toast.success(`Added role "${role.name}" (${role.label}).`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(id: string, role: RoleRecord) {
    setBusy(true);
    try {
      const body: Record<string, string> = {};
      if (!role.builtin && editName.trim() && editName.trim() !== role.name) {
        body.name = editName.trim();
      }
      if (editLabel.trim() && editLabel.trim() !== role.label) {
        body.label = editLabel.trim();
      }
      if (Object.keys(body).length === 0) {
        setEditingId(null);
        return;
      }
      const res = await fetch(apiPath(`/api/org/roles/${id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Save failed (${res.status})`);
      }
      const { role: updated } = (await res.json()) as { role: RoleRecord };
      setRoles((list) => list.map((r) => (r.id === id ? updated : r)));
      setEditingId(null);
      toast.success(`Saved "${updated.label}".`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-accent" />
          Roles ({roles.length})
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Add row */}
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <Input
            placeholder="Stable name (SUPERVISOR)"
            value={newName}
            onChange={(e) => setNewName(e.target.value.toUpperCase())}
            maxLength={40}
          />
          <Input
            placeholder="Label (Supervisor)"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            maxLength={60}
          />
          <Button onClick={addNew} disabled={busy} className="gap-1.5">
            <Plus className="h-4 w-4" />
            Add role
          </Button>
        </div>
        <div className="text-xs text-muted-foreground -mt-2">
          Stable name is what Evently stores on each user; label is the
          pretty name shown in the dropdown. New roles start without any
          permissions — you&apos;ll wire rules in a later step.
        </div>

        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[45%]">Name / Label</TableHead>
                <TableHead>Stable name</TableHead>
                <TableHead className="w-[160px] text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.map((r) => {
                const isEditing = editingId === r.id;
                return (
                  <TableRow key={r.id}>
                    <TableCell>
                      {isEditing ? (
                        <Input
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") saveEdit(r.id, r);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          placeholder="Label"
                          maxLength={60}
                          autoFocus
                          className="h-8"
                        />
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{r.label}</span>
                          {r.builtin && (
                            <Badge variant="muted" className="gap-1 text-[0.65rem]">
                              <Lock className="h-2.5 w-2.5" />
                              Built-in
                            </Badge>
                          )}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {isEditing && !r.builtin ? (
                        <Input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value.toUpperCase())}
                          placeholder="STABLE_NAME"
                          maxLength={40}
                          className="h-8"
                        />
                      ) : (
                        r.name
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {isEditing ? (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1"
                            onClick={() => saveEdit(r.id, r)}
                            disabled={busy}
                          >
                            <Check className="h-3.5 w-3.5" />
                            Save
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditingId(null)}
                            disabled={busy}
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditingId(r.id);
                              setEditName(r.name);
                              setEditLabel(r.label);
                            }}
                            title="Edit label (and stable name if non-built-in)"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={r.builtin}
                            onClick={() => onDelete(r)}
                            title={r.builtin ? "Built-in roles can't be deleted" : "Delete"}
                            className="text-destructive hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
