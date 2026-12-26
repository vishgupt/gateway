import { useState, type FormEvent } from 'react';
import { ArrowRight, Building2, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useOptionalAuth } from '../lib/auth';
import { useOptionalScope } from '../lib/scope';
import type { Organization } from '../lib/types';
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
  TableHead,
  Td,
  Th,
  Tr,
} from '../components/ui';

export function OrganizationsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.organizations.list()
  );
  const authCtx = useOptionalAuth();
  const scope = useOptionalScope();
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Organization | null;
  }>({ open: false, editing: null });
  const [name, setName] = useState('');
  const [initialWorkspaceName, setInitialWorkspaceName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Organization | null>(null);

  const openModal = (editing: Organization | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setName(editing?.name ?? '');
    setInitialWorkspaceName('');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const afterMutation = async () => {
    reload();
    await authCtx?.refreshContext();
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      if (modal.editing) {
        await api.organizations.update(modal.editing.id, { name });
      } else {
        await api.organizations.create({
          name,
          ...(initialWorkspaceName.trim()
            ? { initialWorkspaceName: initialWorkspaceName.trim() }
            : {}),
        });
      }
      closeModal();
      await afterMutation();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    const deletedId = deleteTarget.id;
    setDeleteTarget(null);
    setActionError(null);
    try {
      await api.organizations.remove(deletedId);
      await reload();
      if (authCtx) {
        const remaining = await api.workspaces.list();
        const currentWs = authCtx.auth?.workspaceId;
        if (currentWs && !remaining.some((w) => w.id === currentWs)) {
          if (remaining[0]) await authCtx.switchWorkspace(remaining[0].id);
          else authCtx.logout();
        } else {
          await authCtx.refreshContext();
        }
      }
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Organizations"
        description="All organizations on this gateway. Open one to manage its workspaces and gateway defaults."
        icon={<Building2 size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New organization
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !data?.length ? (
        <EmptyState
          icon={<Building2 size={20} />}
          title="No organizations yet"
          description="Create an organization to start grouping workspaces."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New organization
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Name</Th>
              <Th>Workspaces</Th>
              <Th>Created</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {data.map((org) => (
              <Tr key={org.id}>
                <Td className="font-medium text-slate-900">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                      <Building2 size={15} />
                    </div>
                    {org.name}
                  </div>
                </Td>
                <Td>
                  <Badge tone="indigo">{org.workspaceCount}</Badge>
                </Td>
                <Td className="text-xs text-slate-500">
                  {org.createdAt
                    ? new Date(org.createdAt).toLocaleString()
                    : '—'}
                </Td>
                <Td className="text-right">
                  <div className="inline-flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => scope?.openOrganization(org.id)}
                    >
                      <ArrowRight size={13} />
                      Open
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openModal(org)}
                    >
                      <Pencil size={13} />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => setDeleteTarget(org)}
                    >
                      <Trash2 size={13} />
                      Delete
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </DataTable>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit organization' : 'Create organization'}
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
            <Field label="Name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Acme Inc."
              />
            </Field>
            {!modal.editing && (
              <Field label="Initial workspace name (optional)">
                <Input
                  value={initialWorkspaceName}
                  onChange={(e) => setInitialWorkspaceName(e.target.value)}
                  placeholder="Production"
                />
              </Field>
            )}
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete organization"
          message={`Delete organization ${deleteTarget.name} and all its workspaces/resources?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
