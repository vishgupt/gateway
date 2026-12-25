import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ConfigRecord, ConfigVersion } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Toggle,
} from '../components/ui';
import { JsonEditor } from '../components/JsonEditor';

export function ConfigsPage() {
  const { data, error, loading, reload } = useLoad(() => api.configs.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ConfigRecord | null;
  }>({
    open: false,
    editing: null,
  });
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [configText, setConfigText] = useState('{}');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ConfigRecord | null>(null);
  const [versions, setVersions] = useState<{
    open: boolean;
    config: ConfigRecord | null;
    items: ConfigVersion[];
  }>({ open: false, config: null, items: [] });

  const openModal = (editing: ConfigRecord | null) => {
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
      setActionError('Config JSON must be a valid JSON object');
      return;
    }
    setSaving(true);
    try {
      if (modal.editing) {
        await api.configs.update(modal.editing.id, {
          name,
          config,
          is_default: isDefault,
        });
      } else {
        await api.configs.create({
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

  const openVersions = async (config: ConfigRecord) => {
    try {
      const items = await api.configs.versions(config.id);
      setVersions({ open: true, config, items });
    } catch (err: any) {
      setActionError(err?.message ?? 'Failed to load versions');
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.configs.remove(deleteTarget.id);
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
        title="Configs"
        action={<Button onClick={() => openModal(null)}>New config</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No configs yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Slug</th>
                <th className="p-3">Name</th>
                <th className="p-3">Version</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((cfg) => (
                <tr
                  key={cfg.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{cfg.slug}</td>
                  <td className="p-3">
                    {cfg.name ?? '—'}{' '}
                    {cfg.is_default && <Badge tone="green">default</Badge>}
                  </td>
                  <td className="p-3">v{cfg.current_version_no ?? '—'}</td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openVersions(cfg)}>
                      Versions
                    </Button>{' '}
                    <Button variant="outline" onClick={() => openModal(cfg)}>
                      Edit
                    </Button>{' '}
                    <Button
                      variant="danger"
                      onClick={() => setDeleteTarget(cfg)}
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
          title={modal.editing ? 'Edit config' : 'Create config'}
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
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Toggle
              checked={isDefault}
              onChange={setIsDefault}
              label="Default config"
            />
            <Field label="Config JSON">
              <JsonEditor
                ariaLabel="Config JSON"
                value={configText}
                onChange={setConfigText}
                rows={10}
              />
            </Field>
          </form>
        </Modal>
      )}

      {versions.open && versions.config && (
        <Modal
          title={`Versions — ${versions.config.slug}`}
          onClose={() => setVersions({ open: false, config: null, items: [] })}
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
              <div key={v.id} className="rounded border border-gray-200 p-3">
                <div className="mb-1 text-xs font-medium text-gray-600">
                  v{v.version_no}
                </div>
                <pre className="overflow-x-auto rounded bg-gray-50 p-2 text-xs">
                  {JSON.stringify(v.config, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete config"
          message={`Delete config ${deleteTarget.slug}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
