import { useState, type FormEvent } from 'react';
import { FileJson2, History, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { RoutingConfigRecord, RoutingConfigVersion } from '../lib/types';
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
  Toggle,
  Tr,
} from '../components/ui';
import { JsonEditor } from '../components/JsonEditor';

export function RoutingConfigsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.routingConfigs.list()
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: RoutingConfigRecord | null;
  }>({
    open: false,
    editing: null,
  });
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [configText, setConfigText] = useState('{}');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RoutingConfigRecord | null>(
    null
  );
  const [versions, setVersions] = useState<{
    open: boolean;
    config: RoutingConfigRecord | null;
    items: RoutingConfigVersion[];
  }>({ open: false, config: null, items: [] });

  const openModal = (editing: RoutingConfigRecord | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setSlug(editing?.slug ?? '');
    setName(editing?.name ?? '');
    setIsDefault(editing?.is_default ?? false);
    setConfigText(JSON.stringify(editing?.config ?? {}, null, 2));
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    let config: Record<string, any>;
    try {
      config = JSON.parse(configText || '{}');
      if (
        typeof config !== 'object' ||
        config === null ||
        Array.isArray(config)
      ) {
        throw new Error('not object');
      }
    } catch {
      setActionError('Routing config JSON must be a valid JSON object');
      return;
    }
    setSaving(true);
    try {
      if (modal.editing) {
        await api.routingConfigs.update(modal.editing.id, {
          name,
          config,
          is_default: isDefault,
        });
      } else {
        await api.routingConfigs.create({
          slug,
          name,
          config,
          is_default: isDefault,
        });
      }
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const openVersions = async (config: RoutingConfigRecord) => {
    try {
      const items = await api.routingConfigs.versions(config.id);
      setVersions({ open: true, config, items });
    } catch (err: any) {
      setActionError(err?.message ?? 'Failed to load versions');
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.routingConfigs.remove(deleteTarget.id);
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
        title="Routing Configs"
        description="Versioned routing configurations synced to the data plane."
        icon={<FileJson2 size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New routing config
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !data?.length ? (
        <EmptyState
          icon={<FileJson2 size={20} />}
          title="No routing configs yet"
          description="Create a routing config to define provider routing and fallbacks."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New routing config
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Slug</Th>
              <Th>Name</Th>
              <Th>Version</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {data.map((cfg) => (
              <Tr key={cfg.id}>
                <Td className="font-mono text-xs font-medium text-slate-900">
                  {cfg.slug}
                </Td>
                <Td>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-700">{cfg.name ?? '—'}</span>
                    {cfg.is_default && <Badge tone="green">default</Badge>}
                  </div>
                </Td>
                <Td>
                  <Badge tone="indigo">v{cfg.current_version_no ?? '—'}</Badge>
                </Td>
                <Td className="text-right">
                  <div className="inline-flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openVersions(cfg)}
                    >
                      <History size={13} />
                      Versions
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openModal(cfg)}
                    >
                      <Pencil size={13} />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => setDeleteTarget(cfg)}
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
          title={
            modal.editing ? 'Edit routing config' : 'Create routing config'
          }
          onClose={closeModal}
          size="lg"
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
                  placeholder="pc-main"
                />
              </Field>
              <Field label="Name">
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Primary config"
                />
              </Field>
            </div>
            <Toggle
              checked={isDefault}
              onChange={setIsDefault}
              label="Default config"
              description="Use this config when an API key has no default assigned."
            />
            <Field label="Routing config JSON">
              <JsonEditor
                ariaLabel="Routing config JSON"
                value={configText}
                onChange={setConfigText}
                rows={12}
              />
            </Field>
          </form>
        </Modal>
      )}

      {versions.open && versions.config && (
        <Modal
          title={`Versions — ${versions.config.slug}`}
          onClose={() => setVersions({ open: false, config: null, items: [] })}
          size="lg"
          footer={
            <Button
              onClick={() =>
                setVersions({ open: false, config: null, items: [] })
              }
            >
              Close
            </Button>
          }
        >
          <div className="space-y-3">
            {versions.items.map((v) => (
              <div
                key={v.id}
                className="overflow-hidden rounded-xl border border-slate-200"
              >
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2">
                  <Badge tone="indigo">v{v.version_no}</Badge>
                </div>
                <pre className="overflow-x-auto bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100">
                  {JSON.stringify(v.config, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete routing config"
          message={`Delete routing config ${deleteTarget.slug}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
