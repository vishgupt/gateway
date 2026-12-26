import { useState, type FormEvent } from 'react';
import { Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { Guardrail } from '../lib/types';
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

const defaultChecks = JSON.stringify(
  [
    {
      id: 'default.contains',
      parameters: { operator: 'any', words: ['secret'] },
    },
  ],
  null,
  2
);
const defaultActions = JSON.stringify({ deny: true, async: false }, null, 2);

export function GuardrailsPage() {
  const { data, error, loading, reload } = useLoad(() => api.guardrails.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Guardrail | null;
  }>({ open: false, editing: null });
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [checksText, setChecksText] = useState(defaultChecks);
  const [actionsText, setActionsText] = useState(defaultActions);
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Guardrail | null>(null);

  const openModal = (editing: Guardrail | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setSlug(editing?.slug ?? '');
    setName(editing?.name ?? '');
    setDescription(editing?.description ?? '');
    setChecksText(
      editing ? JSON.stringify(editing.checks ?? [], null, 2) : defaultChecks
    );
    setActionsText(
      editing ? JSON.stringify(editing.actions ?? {}, null, 2) : defaultActions
    );
    setStatus(editing?.status ?? 'active');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    let checks: any[];
    let actions: Record<string, any>;
    try {
      checks = JSON.parse(checksText || '[]');
      if (!Array.isArray(checks)) throw new Error('checks');
    } catch {
      setActionError('Checks must be a valid JSON array');
      return;
    }
    try {
      actions = JSON.parse(actionsText || '{}');
      if (
        typeof actions !== 'object' ||
        actions === null ||
        Array.isArray(actions)
      ) {
        throw new Error('actions');
      }
    } catch {
      setActionError('Actions must be a valid JSON object');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        slug,
        name,
        description: description.trim() || null,
        checks,
        actions,
        status,
      };
      if (modal.editing) await api.guardrails.update(modal.editing.id, payload);
      else await api.guardrails.create(payload);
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
      await api.guardrails.remove(deleteTarget.id);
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
        title="Guardrails"
        description="Reusable check definitions. Reference by slug from routing configs; changes apply on deploy."
        icon={<ShieldCheck size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New guardrail
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !data?.length ? (
        <EmptyState
          icon={<ShieldCheck size={20} />}
          title="No guardrails yet"
          description="Create a guardrail with checks and actions, then reference its slug in a routing config."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New guardrail
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Name</Th>
              <Th>Slug</Th>
              <Th>Checks</Th>
              <Th>Actions</Th>
              <Th>Status</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {data.map((g) => (
              <Tr key={g.id}>
                <Td className="font-medium text-slate-900">{g.name}</Td>
                <Td>
                  <code className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {g.slug}
                  </code>
                </Td>
                <Td>
                  <Badge tone="indigo">{g.checks.length}</Badge>
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1.5">
                    {g.actions?.deny && <Badge tone="red">deny</Badge>}
                    {g.actions?.async && <Badge tone="amber">async</Badge>}
                    {!g.actions?.deny && !g.actions?.async && (
                      <span className="text-xs text-slate-500">—</span>
                    )}
                  </div>
                </Td>
                <Td>
                  <Badge tone={g.status === 'active' ? 'green' : 'gray'}>
                    {g.status}
                  </Badge>
                </Td>
                <Td className="text-right">
                  <div className="inline-flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openModal(g)}
                    >
                      <Pencil size={13} />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() => setDeleteTarget(g)}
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
          title={modal.editing ? 'Edit guardrail' : 'Create guardrail'}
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
              <Field label="Name">
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="No secrets"
                />
              </Field>
              <Field label="Slug">
                <Input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="no-secrets"
                />
              </Field>
            </div>
            <Field label="Description">
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional description"
              />
            </Field>
            <Field
              label="Checks JSON"
              hint="Array of checks, e.g. default.contains, default.regexMatch, default.webhook."
            >
              <JsonEditor
                ariaLabel="Checks JSON"
                value={checksText}
                onChange={setChecksText}
                rows={8}
              />
            </Field>
            <Field
              label="Actions JSON"
              hint="Hook actions: deny, async, on_fail, on_success."
            >
              <JsonEditor
                ariaLabel="Actions JSON"
                value={actionsText}
                onChange={setActionsText}
                rows={6}
              />
            </Field>
            <Field label="Status">
              <Select
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value as 'active' | 'archived')
                }
              >
                <option value="active">active</option>
                <option value="archived">archived</option>
              </Select>
            </Field>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete guardrail"
          message={`Delete guardrail ${deleteTarget.name}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
