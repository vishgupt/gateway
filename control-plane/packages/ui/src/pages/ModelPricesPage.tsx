import { useState, type FormEvent } from 'react';
import { CircleDollarSign, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ModelPrice } from '../lib/types';
import {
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
  Tr,
} from '../components/ui';

export function ModelPricesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.modelPrices.list()
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ModelPrice | null;
  }>({
    open: false,
    editing: null,
  });
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [inputCost, setInputCost] = useState('');
  const [outputCost, setOutputCost] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ModelPrice | null>(null);

  const openModal = (editing: ModelPrice | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setProvider(editing?.provider ?? '');
    setModel(editing?.model ?? '');
    setInputCost(editing ? String(editing.input_cost_per_million) : '');
    setOutputCost(editing ? String(editing.output_cost_per_million) : '');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      const payload = {
        provider,
        model,
        input_cost_per_million: Number(inputCost || 0),
        output_cost_per_million: Number(outputCost || 0),
      };
      if (modal.editing)
        await api.modelPrices.update(modal.editing.id, payload);
      else await api.modelPrices.create(payload);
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
      await api.modelPrices.remove(deleteTarget.id);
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
        title="Model Prices"
        description="Global per-token pricing used to enforce USD budgets across all organizations and workspaces."
        icon={<CircleDollarSign size={18} />}
        action={
          <Button onClick={() => openModal(null)}>
            <Plus size={15} />
            New price
          </Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <LoadingState />
      ) : !data?.length ? (
        <EmptyState
          icon={<CircleDollarSign size={20} />}
          title="No model prices yet"
          description="Add pricing for the models you use to enable cost budgets."
          action={
            <Button onClick={() => openModal(null)}>
              <Plus size={15} />
              New price
            </Button>
          }
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Provider</Th>
              <Th>Model</Th>
              <Th>Input $/1M</Th>
              <Th>Output $/1M</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {data.map((p) => (
              <Tr key={p.id}>
                <Td>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {p.provider}
                  </span>
                </Td>
                <Td className="font-medium text-slate-900">{p.model}</Td>
                <Td className="font-mono text-xs text-slate-700">
                  ${p.input_cost_per_million}
                </Td>
                <Td className="font-mono text-xs text-slate-700">
                  ${p.output_cost_per_million}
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
          title={modal.editing ? 'Edit model price' : 'Add model price'}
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
              <Field label="Provider">
                <Input
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                  placeholder="openai"
                />
              </Field>
              <Field label="Model">
                <Input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="gpt-4o"
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Input cost per million">
                <Input
                  type="number"
                  step="any"
                  value={inputCost}
                  onChange={(e) => setInputCost(e.target.value)}
                  placeholder="0.00"
                />
              </Field>
              <Field label="Output cost per million">
                <Input
                  type="number"
                  step="any"
                  value={outputCost}
                  onChange={(e) => setOutputCost(e.target.value)}
                  placeholder="0.00"
                />
              </Field>
            </div>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete model price"
          message={`Delete price for ${deleteTarget.provider}/${deleteTarget.model}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
