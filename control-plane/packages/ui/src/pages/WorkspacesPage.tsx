import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useOptionalAuth } from '../lib/auth';
import type { Organization, Workspace } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
} from '../components/ui';

export function WorkspacesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.workspaces.list(), api.organizations.list()])
  );
  const workspaces = data?.[0] ?? [];
  const organizations: Organization[] = data?.[1] ?? [];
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

  const onSwitch = async (workspace: Workspace) => {
    try {
      await authCtx?.switchWorkspace(workspace.id);
    } catch (err: any) {
      setActionError(err?.message ?? 'Switch failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Workspaces"
        action={<Button onClick={() => openModal(null)}>New workspace</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !workspaces.length ? (
        <p className="text-sm text-gray-500">No workspaces yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Workspace</th>
                <th className="p-3">Organization</th>
                <th className="p-3">Created</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {workspaces.map((w) => {
                const active = authCtx?.auth?.workspaceId === w.id;
                return (
                  <tr
                    key={w.id}
                    className="border-b border-gray-100 last:border-0"
                  >
                    <td className="p-3 font-medium">
                      {w.name} {active && <Badge tone="green">active</Badge>}
                    </td>
                    <td className="p-3">{w.organizationName}</td>
                    <td className="p-3 text-xs text-gray-600">
                      {w.createdAt
                        ? new Date(w.createdAt).toLocaleString()
                        : '—'}
                    </td>
                    <td className="p-3 text-right">
                      {!active && (
                        <>
                          <Button variant="outline" onClick={() => onSwitch(w)}>
                            Switch
                          </Button>{' '}
                        </>
                      )}
                      <Button variant="outline" onClick={() => openModal(w)}>
                        Edit
                      </Button>{' '}
                      <Button
                        variant="danger"
                        onClick={() => setDeleteTarget(w)}
                      >
                        Delete
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Organization">
              <Select
                value={orgId}
                disabled={Boolean(modal.editing)}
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
              <Input value={name} onChange={(e) => setName(e.target.value)} />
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
