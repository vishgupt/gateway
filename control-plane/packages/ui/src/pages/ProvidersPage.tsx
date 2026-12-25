import { useState, type FormEvent } from 'react';
import { Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { Provider } from '../lib/types';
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
        description="Upstream model providers and their credentials."
        icon={<Plug size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New provider
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !data?.length ? (
        <EmptyState
          icon={<Plug size={20} />}
          title="No providers yet"
          description="Add an upstream provider such as OpenAI, Anthropic, or Bedrock."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New provider
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Slug</Th>
              <Th>Type</Th>
              <Th>Status</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {data.map((p) => (
              <Tr key={p.id}>
                <Td className="font-medium text-slate-900">{p.slug}</Td>
                <Td>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {p.provider_type}
                  </span>
                </Td>
                <Td>
                  <Badge tone={p.status === 'active' ? 'green' : 'gray'}>
                    {p.status}
                  </Badge>
                </Td>
                <Td className="text-right">
                  <div className="inline-flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openModal(p)}
                    >
                      <Pencil size={13} />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => setDeleteTarget(p)}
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
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Slug">
                <Input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="openai-prod"
                />
              </Field>
              <Field label="Provider type">
                <Input
                  value={providerType}
                  onChange={(e) => setProviderType(e.target.value)}
                />
              </Field>
            </div>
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
