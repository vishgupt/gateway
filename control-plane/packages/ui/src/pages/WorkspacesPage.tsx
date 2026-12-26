import { useState, type FormEvent } from 'react';
import { ArrowRight, FolderKanban, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useOptionalAuth } from '../lib/auth';
import { useOptionalScope } from '../lib/scope';
import type { Organization, Workspace } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  Select,
  TableHead,
  Td,
  Th,
  Tr,
} from '../components/ui';

export function WorkspacesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.workspaces.list(), api.organizations.list()])
  );
  const allWorkspaces = data?.[0] ?? [];
  const organizations: Organization[] = data?.[1] ?? [];
  const scope = useOptionalScope();
  const orgFilter = scope?.selectedOrgId || organizations[0]?.id || '';
  const workspaces = orgFilter
    ? allWorkspaces.filter((w) => w.organizationId === orgFilter)
    : allWorkspaces;
  const authCtx = useOptionalAuth();
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Workspace | null;
  }>({ open: false, editing: null });
  const [orgId, setOrgId] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);

  const openModal = (editing: Workspace | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setOrgId(
      editing?.organizationId ||
        scope?.selectedOrgId ||
        authCtx?.organization?.id ||
        organizations[0]?.id ||
        ''
    );
    setName(editing?.name ?? '');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      if (modal.editing) {
        await api.workspaces.update(modal.editing.id, { name });
      } else {
        await api.workspaces.create({ orgId, name });
      }
      closeModal();
      reload();
      await authCtx?.refreshContext();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setActionError(null);
    try {
      await api.workspaces.remove(target.id);
      const remaining = await api.workspaces.list();
      if (authCtx && authCtx.auth?.workspaceId === target.id) {
        if (remaining[0]) await authCtx.switchWorkspace(remaining[0].id);
        else authCtx.logout();
      } else {
        await authCtx?.refreshContext();
      }
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Workspaces"
        description="Isolated environments for routing configs, keys, and policies."
        icon={<FolderKanban size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New workspace
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !workspaces.length ? (
        <EmptyState
          icon={<FolderKanban size={20} />}
          title="No workspaces yet"
          description="Create a workspace to configure routing, keys, and policies."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New workspace
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Workspace</Th>
              <Th>Organization</Th>
              <Th>Created</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {workspaces.map((w) => {
              const active = authCtx?.auth?.workspaceId === w.id;
              return (
                <Tr key={w.id}>
                  <Td className="font-medium text-slate-900">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                        <FolderKanban size={15} />
                      </div>
                      {w.name}
                      {active && (
                        <Badge tone={scope ? 'emerald' : 'green'}>
                          {scope ? 'current' : 'active'}
                        </Badge>
                      )}
                    </div>
                  </Td>
                  <Td className="text-slate-600">{w.organizationName}</Td>
                  <Td className="text-xs text-slate-500">
                    {w.createdAt ? new Date(w.createdAt).toLocaleString() : '—'}
                  </Td>
                  <Td className="text-right">
                    <div className="inline-flex gap-1.5">
                      {scope && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            void scope.openWorkspace(w);
                          }}
                        >
                          <ArrowRight size={13} />
                          Open
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openModal(w)}
                      >
                        <Pencil size={13} />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-red-600 hover:bg-red-50 hover:text-red-700"
                        onClick={() => setDeleteTarget(w)}
                      >
                        <Trash2 size={13} />
                        Delete
                      </Button>
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </DataTable>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit workspace' : 'Create workspace'}
          onClose={closeModal}
          footer={
            <>
              <Button variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button onClick={onSubmit} disabled={saving}>
                Save
              </Button>
            </>
          }
        >
          <ErrorBanner message={actionError} />
          <form onSubmit={onSubmit} className="space-y-4">
            <Field label="Organization">
              <Select
                value={orgId}
                disabled={Boolean(modal.editing) || Boolean(scope)}
                onChange={(e) => setOrgId(e.target.value)}
              >
                {organizations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Production"
              />
            </Field>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete workspace"
          message={`Delete workspace ${deleteTarget.name} and all its resources?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
