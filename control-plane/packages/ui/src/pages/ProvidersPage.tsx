import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { Provider } from '../lib/types';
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
import { JsonEditor } from '../components/JsonEditor';

export function ProvidersPage() {
  const { data, error, loading, reload } = useLoad(() => api.providers.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Provider | null;
  }>({
    open: false,
    editing: null,
  });
  const [slug, setSlug] = useState('');
  const [providerType, setProviderType] = useState('openai');
  const [status, setStatus] = useState('active');
  const [credentialsText, setCredentialsText] = useState('{}');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Provider | null>(null);

  const openModal = (editing: Provider | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setSlug(editing?.slug ?? '');
    setProviderType(editing?.provider_type ?? 'openai');
    setStatus(editing?.status ?? 'active');
    setCredentialsText(JSON.stringify(editing?.credentials ?? {}, null, 2));
  };

  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    let credentials: Record<string, any>;
    try {
      credentials = JSON.parse(credentialsText || '{}');
    } catch {
      setActionError('Credentials must be valid JSON');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        slug,
        provider_type: providerType,
        credentials,
        status,
      };
      if (modal.editing) await api.providers.update(modal.editing.id, payload);
      else await api.providers.create(payload);
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.providers.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Providers"
        action={<Button onClick={() => openModal(null)}>New provider</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No providers yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Slug</th>
                <th className="p-3">Type</th>
                <th className="p-3">Status</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{p.slug}</td>
                  <td className="p-3">{p.provider_type}</td>
                  <td className="p-3">
                    <Badge tone={p.status === 'active' ? 'green' : 'gray'}>
                      {p.status}
                    </Badge>
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(p)}>
                      Edit
                    </Button>{' '}
                    <Button variant="danger" onClick={() => setDeleteTarget(p)}>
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
          title={modal.editing ? 'Edit provider' : 'Create provider'}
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
            <Field label="Slug">
              <Input value={slug} onChange={(e) => setSlug(e.target.value)} />
            </Field>
            <Field label="Provider type">
              <Input
                value={providerType}
                onChange={(e) => setProviderType(e.target.value)}
              />
            </Field>
            <Field label="Status">
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="active">active</option>
                <option value="disabled">disabled</option>
              </Select>
            </Field>
            <Field label="Credentials JSON">
              <JsonEditor
                ariaLabel="Credentials JSON"
                value={credentialsText}
                onChange={setCredentialsText}
              />
            </Field>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete provider"
          message={`Delete provider ${deleteTarget.slug}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
