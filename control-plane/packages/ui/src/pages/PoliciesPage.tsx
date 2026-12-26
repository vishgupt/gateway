import { useState, type FormEvent } from 'react';
import {
  Archive,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type {
  ApiKeyRecord,
  Policy,
  PolicyCondition,
  PolicyKind,
  PolicyMetric,
  PolicyWindow,
} from '../lib/types';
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

const METRICS_BY_KIND: Record<PolicyKind, PolicyMetric[]> = {
  rate_limit: ['requests', 'tokens'],
  usage_limit: ['cost_usd'],
};

const WINDOWS_BY_METRIC: Record<PolicyMetric, PolicyWindow[]> = {
  requests: ['minute'],
  tokens: ['minute'],
  cost_usd: ['day', 'month'],
};

type Target = 'workspace' | 'all_keys' | 'selected_keys';

function parseTarget(policy: Policy | null): {
  target: Target;
  selectedKeyIds: string[];
} {
  const condition = policy?.conditions?.[0];
  if (!condition) return { target: 'workspace', selectedKeyIds: [] };
  if (condition.value === '*')
    return { target: 'all_keys', selectedKeyIds: [] };
  return {
    target: 'selected_keys',
    selectedKeyIds: Array.isArray(condition.value) ? condition.value : [],
  };
}

function appliesToLabel(policy: Policy, apiKeys: ApiKeyRecord[]): string {
  const condition = policy.conditions?.[0];
  if (!condition) return 'Workspace';
  if (condition.value === '*') return 'All API keys';
  const ids = Array.isArray(condition.value) ? condition.value : [];
  if (ids.length === 1) {
    const key = apiKeys.find((k) => k.id === ids[0]);
    return key ? key.name : ids[0];
  }
  return `${ids.length} API keys`;
}

export function PoliciesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.policies.list(), api.apiKeys.list()])
  );
  const policies = data?.[0] ?? [];
  const apiKeys: ApiKeyRecord[] = data?.[1] ?? [];
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Policy | null;
  }>({ open: false, editing: null });
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PolicyKind>('rate_limit');
  const [metric, setMetric] = useState<PolicyMetric>('requests');
  const [window, setWindow] = useState<PolicyWindow>('minute');
  const [limitAmount, setLimitAmount] = useState('');
  const [target, setTarget] = useState<Target>('workspace');
  const [selectedKeyIds, setSelectedKeyIds] = useState<string[]>([]);
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Policy | null>(null);

  const openModal = (editing: Policy | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    const initialKind = editing?.kind ?? 'rate_limit';
    const initialMetric = editing?.metric ?? METRICS_BY_KIND[initialKind][0];
    setName(editing?.name ?? '');
    setKind(initialKind);
    setMetric(initialMetric);
    setWindow(
      editing?.window ?? WINDOWS_BY_METRIC[initialMetric][0] ?? 'minute'
    );
    setLimitAmount(editing ? String(editing.limit_amount) : '');
    const parsed = parseTarget(editing);
    setTarget(parsed.target);
    setSelectedKeyIds(parsed.selectedKeyIds);
    setStatus(editing?.status ?? 'active');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onKindChange = (value: PolicyKind) => {
    setKind(value);
    const nextMetric = METRICS_BY_KIND[value][0];
    setMetric(nextMetric);
    setWindow(WINDOWS_BY_METRIC[nextMetric][0]);
  };

  const onMetricChange = (value: PolicyMetric) => {
    setMetric(value);
    setWindow(WINDOWS_BY_METRIC[value][0]);
  };

  const toggleKey = (keyId: string) => {
    setSelectedKeyIds((prev) =>
      prev.includes(keyId)
        ? prev.filter((id) => id !== keyId)
        : [...prev, keyId]
    );
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const limit = Number(limitAmount);
    if (!Number.isFinite(limit) || limit <= 0) {
      setActionError('Limit must be greater than 0');
      return;
    }
    if (target === 'selected_keys' && selectedKeyIds.length === 0) {
      setActionError('Select at least one API key');
      return;
    }
    const conditions: PolicyCondition[] =
      target === 'workspace'
        ? []
        : [
            {
              key: 'api_key',
              value: target === 'all_keys' ? '*' : selectedKeyIds,
            },
          ];
    const payload = {
      name,
      kind,
      metric,
      window,
      limit_amount: limit,
      conditions,
      status,
    };
    setSaving(true);
    try {
      if (modal.editing) {
        await api.policies.update(modal.editing.id, payload);
      } else {
        await api.policies.create(payload);
      }
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onToggleStatus = async (policy: Policy) => {
    setActionError(null);
    try {
      await api.policies.update(policy.id, {
        status: policy.status === 'active' ? 'archived' : 'active',
      });
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Update failed');
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.policies.remove(deleteTarget.id);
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
        title="Policies"
        description="One limit per policy, applied to the workspace or specific API keys."
        icon={<ShieldCheck size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New policy
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !policies.length ? (
        <EmptyState
          icon={<ShieldCheck size={20} />}
          title="No policies yet"
          description="Create a rate limit or usage budget for this workspace."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New policy
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Name</Th>
              <Th>Limit</Th>
              <Th>Applies to</Th>
              <Th>Status</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {policies.map((p) => (
              <Tr key={p.id}>
                <Td className="font-medium text-slate-900">{p.name}</Td>
                <Td>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={p.kind === 'rate_limit' ? 'indigo' : 'amber'}>
                      {p.kind === 'rate_limit' ? 'Rate limit' : 'Usage budget'}
                    </Badge>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                      {p.metric}/{p.window}: {p.limit_amount}
                    </span>
                  </div>
                </Td>
                <Td className="text-slate-600">{appliesToLabel(p, apiKeys)}</Td>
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
                      variant="outline"
                      size="sm"
                      onClick={() => onToggleStatus(p)}
                    >
                      {p.status === 'active' ? (
                        <>
                          <Archive size={13} />
                          Archive
                        </>
                      ) : (
                        <>
                          <RotateCcw size={13} />
                          Activate
                        </>
                      )}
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
          title={modal.editing ? 'Edit policy' : 'Create policy'}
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
            <Field label="Name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Per-key RPM"
              />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Policy type">
                <Select
                  value={kind}
                  onChange={(e) => onKindChange(e.target.value as PolicyKind)}
                >
                  <option value="rate_limit">Rate limit</option>
                  <option value="usage_limit">Usage budget</option>
                </Select>
              </Field>
              <Field label="Metric">
                <Select
                  value={metric}
                  onChange={(e) =>
                    onMetricChange(e.target.value as PolicyMetric)
                  }
                >
                  {METRICS_BY_KIND[kind].map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Window">
                <Select
                  value={window}
                  onChange={(e) => setWindow(e.target.value as PolicyWindow)}
                >
                  {WINDOWS_BY_METRIC[metric].map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Limit">
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={limitAmount}
                  onChange={(e) => setLimitAmount(e.target.value)}
                  placeholder="60"
                />
              </Field>
            </div>
            <Field label="Applies to">
              <Select
                value={target}
                onChange={(e) => setTarget(e.target.value as Target)}
              >
                <option value="workspace">Whole workspace (shared)</option>
                <option value="all_keys">All API keys (per key)</option>
                <option value="selected_keys">Specific API keys</option>
              </Select>
            </Field>
            {target === 'selected_keys' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                <div className="mb-2 text-xs font-medium text-slate-700">
                  API keys
                </div>
                {apiKeys.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No API keys in this workspace yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {apiKeys.map((k) => (
                      <label
                        key={k.id}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-white"
                      >
                        <input
                          type="checkbox"
                          aria-label={k.name}
                          checked={selectedKeyIds.includes(k.id)}
                          onChange={() => toggleKey(k.id)}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span className="text-slate-700">{k.name}</span>
                        <code className="font-mono text-[11px] text-slate-400">
                          {k.key_prefix}…
                        </code>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
            <p className="text-xs text-slate-500">
              Whole workspace shares one counter. API key targets apply
              separately to each key.
            </p>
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
          title="Delete policy"
          message={`Delete policy ${deleteTarget.name}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
