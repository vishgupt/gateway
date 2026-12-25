import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ApiKeyRecord, Policy, PolicyRuleInput } from '../lib/types';
import { WINDOWS_BY_METRIC, validatePolicyRules } from '../lib/policyRules';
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
        action={<Button onClick={() => openModal(null)}>New policy</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !policies.length ? (
        <p className="text-sm text-gray-500">No policies yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Rules</th>
                <th className="p-3">Bindings</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {policies.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{p.name}</td>
                  <td className="p-3 text-xs">
                    {p.rules.map((r) => (
                      <div key={r.id}>
                        {r.metric}/{r.window}: {r.limit_amount}
                      </div>
                    ))}
                  </td>
                  <td className="p-3">
                    <Badge>{p.bindings.length}</Badge>
                  </td>
                  <td className="p-3 text-right">
                    <Button
                      variant="outline"
                      onClick={() => {
                        setBindTarget(p);
                        setBindType('api_key');
                        setBindEntityId(apiKeys[0]?.id ?? '');
                      }}
                    >
                      Bindings
                    </Button>{' '}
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
          title={modal.editing ? 'Edit policy' : 'Create policy'}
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
            <div className="space-y-2">
              {rules.map((rule, index) => (
                <div key={index} className="grid grid-cols-4 gap-2">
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
                  <Input
                    aria-label={`Rule ${index + 1} limit`}
                    type="number"
                    value={rule.limit_amount}
                    onChange={(e) =>
                      updateRule(index, { limit_amount: e.target.value })
                    }
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setRules((prev) => prev.filter((_, i) => i !== index))
                    }
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                onClick={() => setRules((prev) => [...prev, emptyRule()])}
              >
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
          <div className="mb-4 space-y-2">
            {bindTarget.bindings.length === 0 ? (
              <p className="text-sm text-gray-500">No bindings yet.</p>
            ) : (
              bindTarget.bindings.map((b) => (
                <div
                  key={`${b.entity_type}:${b.entity_id}`}
                  className="flex items-center justify-between rounded border border-gray-200 p-2 text-xs"
                >
                  <span>
                    {b.entity_type}: {b.entity_id}
                  </span>
                  <Button
                    variant="outline"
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
              Bind
            </Button>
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
