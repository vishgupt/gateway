import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ApiKeyRecord, ConfigRecord } from '../lib/types';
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
import { KeyRevealModal } from '../components/KeyRevealModal';

export function ApiKeysPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.apiKeys.list(), api.configs.list()])
  );
  const keys = data?.[0] ?? [];
  const configs: ConfigRecord[] = data?.[1] ?? [];
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ApiKeyRecord | null;
  }>({
    open: false,
    editing: null,
  });
  const [name, setName] = useState('');
  const [defaultConfigId, setDefaultConfigId] = useState('');
  const [scopesText, setScopesText] = useState('');
  const [status, setStatus] = useState('active');
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<{
    title: string;
    key: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ApiKeyRecord | null>(null);

  const openModal = (editing: ApiKeyRecord | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setName(editing?.name ?? '');
    setDefaultConfigId(editing?.default_config_id ?? '');
    setScopesText((editing?.scopes ?? []).join(','));
    setStatus(editing?.status ?? 'active');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      const payload: any = {
        name,
        scopes: scopesText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      if (defaultConfigId) payload.default_config_id = defaultConfigId;
      if (!modal.editing) {
        const created = await api.apiKeys.create(payload);
        if (created.key)
          setRevealed({ title: 'API key created', key: created.key });
      } else {
        payload.status = status;
        if (modal.editing.default_config_id && !defaultConfigId) {
          payload.default_config_id = null;
        }
        await api.apiKeys.update(modal.editing.id, payload);
      }
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onRotate = async (key: ApiKeyRecord) => {
    try {
      const rotated = await api.apiKeys.rotate(key.id);
      if (rotated.key)
        setRevealed({ title: 'API key rotated', key: rotated.key });
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Rotate failed');
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.apiKeys.remove(deleteTarget.id);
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
        title="API Keys"
        action={<Button onClick={() => openModal(null)}>New API key</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !keys.length ? (
        <p className="text-sm text-gray-500">No API keys yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Prefix</th>
                <th className="p-3">Status</th>
                <th className="p-3">Default config</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr
                  key={k.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{k.name}</td>
                  <td className="p-3 font-mono text-xs">{k.key_prefix}…</td>
                  <td className="p-3">
                    <Badge tone={k.status === 'active' ? 'green' : 'red'}>
                      {k.status}
                    </Badge>
                  </td>
                  <td className="p-3">
                    {configs.find((c) => c.id === k.default_config_id)?.slug ??
                      '—'}
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(k)}>
                      Edit
                    </Button>{' '}
                    <Button variant="outline" onClick={() => onRotate(k)}>
                      Rotate
                    </Button>{' '}
                    <Button variant="danger" onClick={() => setDeleteTarget(k)}>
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
          title={modal.editing ? 'Edit API key' : 'Create API key'}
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
            <Field label="Default config">
              <Select
                value={defaultConfigId}
                onChange={(e) => setDefaultConfigId(e.target.value)}
              >
                <option value="">None</option>
                {configs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.slug}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Scopes (comma separated)">
              <Input
                value={scopesText}
                onChange={(e) => setScopesText(e.target.value)}
              />
            </Field>
            {modal.editing && (
              <Field label="Status">
                <Select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="active">active</option>
                  <option value="revoked">revoked</option>
                </Select>
              </Field>
            )}
          </form>
        </Modal>
      )}

      {revealed && (
        <KeyRevealModal
          title={revealed.title}
          apiKey={revealed.key}
          onClose={() => setRevealed(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete API key"
          message={`Delete API key ${deleteTarget.name}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
