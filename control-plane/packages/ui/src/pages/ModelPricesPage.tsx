import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ModelPrice } from '../lib/types';
import {
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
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
        action={<Button onClick={() => openModal(null)}>New price</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No model prices yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Provider</th>
                <th className="p-3">Model</th>
                <th className="p-3">Input $/1M</th>
                <th className="p-3">Output $/1M</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3">{p.provider}</td>
                  <td className="p-3 font-medium">{p.model}</td>
                  <td className="p-3">{p.input_cost_per_million}</td>
                  <td className="p-3">{p.output_cost_per_million}</td>
                  <td className="p-3 text-right">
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
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Provider">
              <Input
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              />
            </Field>
            <Field label="Model">
              <Input value={model} onChange={(e) => setModel(e.target.value)} />
            </Field>
            <Field label="Input cost per million">
              <Input
                type="number"
                step="any"
                value={inputCost}
                onChange={(e) => setInputCost(e.target.value)}
              />
            </Field>
            <Field label="Output cost per million">
              <Input
                type="number"
                step="any"
                value={outputCost}
                onChange={(e) => setOutputCost(e.target.value)}
              />
            </Field>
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
