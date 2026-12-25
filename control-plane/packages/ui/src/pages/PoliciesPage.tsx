import { useState, type FormEvent } from 'react';
import { Link2, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ApiKeyRecord, Policy, PolicyRuleInput } from '../lib/types';
import { WINDOWS_BY_METRIC, validatePolicyRules } from '../lib/policyRules';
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

type DraftRule = { metric: string; window: string; limit_amount: string };

const emptyRule = (): DraftRule => ({
  metric: 'requests',
  window: 'minute',
  limit_amount: '',
});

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
  }>({
    open: false,
    editing: null,
  });
  const [name, setName] = useState('');
  const [rules, setRules] = useState<DraftRule[]>([emptyRule()]);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Policy | null>(null);
  const [bindTarget, setBindTarget] = useState<Policy | null>(null);
  const [bindType, setBindType] = useState<'api_key' | 'workspace'>('api_key');
  const [bindEntityId, setBindEntityId] = useState('');

  const openModal = (editing: Policy | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setName(editing?.name ?? '');
    setRules(
      editing?.rules?.length
        ? editing.rules.map((r) => ({
            metric: r.metric,
            window: r.window,
            limit_amount: String(r.limit_amount),
          }))
        : [emptyRule()]
    );
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const updateRule = (index: number, patch: Partial<DraftRule>) => {
    setRules((prev) =>
      prev.map((r, i) => (i === index ? { ...r, ...patch } : r))
    );
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const parsed: PolicyRuleInput[] = rules.map((r) => ({
      metric: r.metric as PolicyRuleInput['metric'],
      window: r.window as PolicyRuleInput['window'],
      limit_amount: Number(r.limit_amount),
    }));
    const validation = validatePolicyRules(parsed);
    if (validation) {
      setActionError(validation);
      return;
    }
    setSaving(true);
    try {
      if (modal.editing) {
        await api.policies.update(modal.editing.id, { name, rules: parsed });
      } else {
        await api.policies.create({ name, rules: parsed });
      }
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
      await api.policies.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  const onBind = async (e: FormEvent) => {
    e.preventDefault();
    if (!bindTarget) return;
    setActionError(null);
    try {
      await api.policies.bind(bindTarget.id, {
        entityType: bindType,
        entityId: bindEntityId,
      });
      setBindEntityId('');
      reload();
      const updated = await api.policies.list();
      const next = updated.find((p) => p.id === bindTarget.id) ?? null;
      setBindTarget(next);
    } catch (err: any) {
      setActionError(err?.message ?? 'Bind failed');
    }
  };

  const onUnbind = async (
    policy: Policy,
    entityType: string,
    entityId: string
  ) => {
    try {
      await api.policies.unbind(policy.id, { entityType, entityId });
      reload();
      const updated = await api.policies.list();
      setBindTarget(updated.find((p) => p.id === policy.id) ?? null);
    } catch (err: any) {
      setActionError(err?.message ?? 'Unbind failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Policies"
        description="Rate limits and spend budgets enforced across keys and workspaces."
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
          description="Create a policy to limit requests, tokens, or spend."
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
              <Th>Rules</Th>
              <Th>Bindings</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {policies.map((p) => (
              <Tr key={p.id}>
                <Td className="font-medium text-slate-900">{p.name}</Td>
                <Td>
                  <div className="flex flex-wrap gap-1.5">
                    {p.rules.map((r) => (
                      <span
                        key={r.id}
                        className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                      >
                        {r.metric}/{r.window}: {r.limit_amount}
                      </span>
                    ))}
                  </div>
                </Td>
                <Td>
                  <Badge tone={p.bindings.length ? 'indigo' : 'gray'}>
                    {p.bindings.length}
                  </Badge>
                </Td>
                <Td className="text-right">
                  <div className="inline-flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setBindTarget(p);
                        setBindType('api_key');
                        setBindEntityId(apiKeys[0]?.id ?? '');
                      }}
                    >
                      <Link2 size={13} />
                      Bindings
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openModal(p)}
                    >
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
                placeholder="Standard limits"
              />
            </Field>
            <div className="space-y-2.5">
              <div className="text-xs font-medium text-slate-700">Rules</div>
              {rules.map((rule, index) => (
                <div
                  key={index}
                  className="grid grid-cols-12 items-center gap-2"
                >
                  <div className="col-span-4">
                    <Select
                      aria-label={`Rule ${index + 1} metric`}
                      value={rule.metric}
                      onChange={(e) => {
                        const metric = e.target.value;
                        updateRule(index, {
                          metric,
                          window: WINDOWS_BY_METRIC[metric][0],
                        });
                      }}
                    >
                      <option value="requests">requests</option>
                      <option value="tokens">tokens</option>
                      <option value="cost_usd">cost_usd</option>
                    </Select>
                  </div>
                  <div className="col-span-3">
                    <Select
                      aria-label={`Rule ${index + 1} window`}
                      value={rule.window}
                      onChange={(e) =>
                        updateRule(index, { window: e.target.value })
                      }
                    >
                      {WINDOWS_BY_METRIC[rule.metric]?.map((w) => (
                        <option key={w} value={w}>
                          {w}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="col-span-3">
                    <Input
                      aria-label={`Rule ${index + 1} limit`}
                      type="number"
                      placeholder="Limit"
                      value={rule.limit_amount}
                      onChange={(e) =>
                        updateRule(index, { limit_amount: e.target.value })
                      }
                    />
                  </div>
                  <div className="col-span-2 text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                      onClick={() =>
                        setRules((prev) => prev.filter((_, i) => i !== index))
                      }
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRules((prev) => [...prev, emptyRule()])}
              >
                <Plus size={13} />
                Add rule
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {bindTarget && (
        <Modal
          title={`Bindings — ${bindTarget.name}`}
          onClose={() => setBindTarget(null)}
        >
          <ErrorBanner message={actionError} />
          <div className="mb-5 space-y-2">
            {bindTarget.bindings.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-xs text-slate-500">
                No bindings yet.
              </p>
            ) : (
              bindTarget.bindings.map((b) => (
                <div
                  key={`${b.entity_type}:${b.entity_id}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge tone="gray">{b.entity_type}</Badge>
                    <span className="truncate font-mono text-slate-600">
                      {b.entity_id}
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    onClick={() =>
                      onUnbind(bindTarget, b.entity_type, b.entity_id)
                    }
                  >
                    Unbind
                  </Button>
                </div>
              ))
            )}
          </div>
          <div className="border-t border-slate-100 pt-4">
            <form onSubmit={onBind} className="space-y-3">
              <Field label="Entity type">
                <Select
                  value={bindType}
                  onChange={(e) =>
                    setBindType(e.target.value as 'api_key' | 'workspace')
                  }
                >
                  <option value="api_key">api_key</option>
                  <option value="workspace">workspace</option>
                </Select>
              </Field>
              {bindType === 'api_key' ? (
                <Field label="API key">
                  <Select
                    value={bindEntityId}
                    onChange={(e) => setBindEntityId(e.target.value)}
                  >
                    <option value="">Select API key</option>
                    {apiKeys.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field
                  label="Workspace ID"
                  hint="Use the workspace ID shown in the topbar"
                >
                  <Input
                    value={bindEntityId}
                    onChange={(e) => setBindEntityId(e.target.value)}
                  />
                </Field>
              )}
              <Button type="submit" disabled={!bindEntityId}>
                <Link2 size={14} />
                Bind
              </Button>
            </form>
          </div>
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
