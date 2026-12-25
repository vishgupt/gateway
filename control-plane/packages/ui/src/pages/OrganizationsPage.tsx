import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useOptionalAuth } from '../lib/auth';
import type { Organization } from '../lib/types';
import {
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
} from '../components/ui';

export function OrganizationsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.organizations.list()
  );
  const authCtx = useOptionalAuth();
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
        action={
          <Button onClick={() => openModal(null)}>New organization</Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No organizations yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Workspaces</th>
                <th className="p-3">Created</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((org) => (
                <tr
                  key={org.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{org.name}</td>
                  <td className="p-3">{org.workspaceCount}</td>
                  <td className="p-3 text-xs text-gray-600">
                    {org.createdAt
                      ? new Date(org.createdAt).toLocaleString()
                      : '—'}
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(org)}>
                      Edit
                    </Button>{' '}
                    <Button
                      variant="danger"
                      onClick={() => setDeleteTarget(org)}
                    >
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            {!modal.editing && (
              <Field label="Initial workspace name (optional)">
                <Input
                  value={initialWorkspaceName}
                  onChange={(e) => setInitialWorkspaceName(e.target.value)}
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
