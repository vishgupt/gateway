import { useState, type FormEvent } from 'react';
import { KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ApiKeyRecord, RoutingConfigRecord } from '../lib/types';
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
import { KeyRevealModal } from '../components/KeyRevealModal';

export function ApiKeysPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.apiKeys.list(), api.routingConfigs.list()])
  );
  const keys = data?.[0] ?? [];
  const routingConfigs: RoutingConfigRecord[] = data?.[1] ?? [];
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ApiKeyRecord | null;
  }>({
    open: false,
    editing: null,
  });
  const [name, setName] = useState('');
  const [defaultRoutingConfigId, setDefaultRoutingConfigId] = useState('');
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
    setDefaultRoutingConfigId(editing?.default_routing_config_id ?? '');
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
      if (defaultRoutingConfigId)
        payload.default_routing_config_id = defaultRoutingConfigId;
      if (!modal.editing) {
        const created = await api.apiKeys.create(payload);
        if (created.key)
          setRevealed({ title: 'API key created', key: created.key });
      } else {
        payload.status = status;
        if (
          modal.editing.default_routing_config_id &&
          !defaultRoutingConfigId
        ) {
          payload.default_routing_config_id = null;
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
        description="Draft API keys. They become usable after the workspace is deployed."
        icon={<KeyRound size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New API key
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !keys.length ? (
        <EmptyState
          icon={<KeyRound size={20} />}
          title="No API keys yet"
          description="Create an API key to route requests through this workspace."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New API key
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Name</Th>
              <Th>Prefix</Th>
              <Th>Status</Th>
              <Th>Default config</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {keys.map((k) => (
              <Tr key={k.id}>
                <Td className="font-medium text-slate-900">{k.name}</Td>
                <Td>
                  <code className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {k.key_prefix}…
                  </code>
                </Td>
                <Td>
                  <Badge tone={k.status === 'active' ? 'green' : 'red'}>
                    {k.status}
                  </Badge>
                </Td>
                <Td className="text-slate-600">
                  {routingConfigs.find(
                    (c) => c.id === k.default_routing_config_id
                  )?.slug ?? '—'}
                </Td>
                <Td className="text-right">
                  <div className="inline-flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openModal(k)}
                    >
                      <Pencil size={13} />
                      Edit
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onRotate(k)}
                    >
                      <RefreshCw size={13} />
                      Rotate
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => setDeleteTarget(k)}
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
          <form onSubmit={onSubmit} className="space-y-4">
            <Field label="Name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="production-app"
              />
            </Field>
            <Field label="Default routing config">
              <Select
                value={defaultRoutingConfigId}
                onChange={(e) => setDefaultRoutingConfigId(e.target.value)}
              >
                <option value="">None</option>
                {routingConfigs.map((c) => (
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
                placeholder="chat, embeddings"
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
