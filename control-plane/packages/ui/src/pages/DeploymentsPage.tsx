import { useState, type FormEvent } from 'react';
import { Rocket } from 'lucide-react';
import { useDeploy } from '../lib/deploy';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  LoadingState,
  PageHeader,
  TableHead,
  Td,
  Th,
  Tr,
} from '../components/ui';

export function DeploymentsPage() {
  const { status, deployments, loading, deploying, error, deploy, forceFail } =
    useDeploy();
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [forcingId, setForcingId] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    try {
      await deploy(note.trim() || undefined);
      setNote('');
    } catch (err: any) {
      setLocalError(err?.message ?? 'Deploy failed');
    }
  };

  const tone = (statusValue: string) => {
    if (statusValue === 'failed') return 'red' as const;
    if (statusValue === 'pending') return 'amber' as const;
    return 'gray' as const;
  };

  const onForceFail = async (id: string) => {
    setLocalError(null);
    setForcingId(id);
    try {
      await forceFail(id);
    } catch (err: any) {
      setLocalError(err?.message ?? 'Failed to force-fail deployment');
    } finally {
      setForcingId(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Deployments"
        description="Publish the current workspace draft as an immutable deployment."
        icon={<Rocket size={18} />}
      />
      <ErrorBanner message={error ?? localError} />
      {loading && !status ? (
        <LoadingState />
      ) : (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {status?.active ? (
                <Badge tone="green">Live v{status.active.version}</Badge>
              ) : (
                <Badge tone="gray">No live deployment</Badge>
              )}
              {status?.pendingChanges && (
                <Badge tone="amber">Draft changes pending</Badge>
              )}
              <span className="text-xs text-slate-500">
                Organization defaults and global model prices are resolved at
                deploy time.
              </span>
            </div>
            <form
              onSubmit={onSubmit}
              className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
            >
              <div className="flex-1">
                <Field label="Deployment note (optional)">
                  <Input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Enable PII guardrail and new fallback"
                  />
                </Field>
              </div>
              <Button type="submit" disabled={deploying}>
                <Rocket size={15} />
                {deploying ? 'Deploying…' : 'Deploy current draft'}
              </Button>
            </form>
          </div>

          {!deployments.length ? (
            <EmptyState
              icon={<Rocket size={20} />}
              title="No deployments yet"
              description="Deploy the current draft to publish a version to the data plane."
            />
          ) : (
            <DataTable>
              <TableHead>
                <tr>
                  <Th>Version</Th>
                  <Th>Status</Th>
                  <Th>Sync</Th>
                  <Th>Note</Th>
                  <Th>Draft rev</Th>
                  <Th>Created</Th>
                  <Th>Activated</Th>
                  <Th>Actions</Th>
                </tr>
              </TableHead>
              <tbody>
                {deployments.map((d) => (
                  <Tr key={d.id}>
                    <Td className="font-mono font-medium text-slate-900">
                      v{d.version}
                    </Td>
                    <Td>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge tone={tone(d.status)}>{d.status}</Badge>
                        {d.isActive && <Badge tone="green">active</Badge>}
                      </div>
                    </Td>
                    <Td className="text-xs text-slate-600">
                      {d.syncApplied ?? 0} applied
                      {d.syncFailed ? (
                        <span className="text-red-600">
                          {' '}
                          · {d.syncFailed} failed
                        </span>
                      ) : null}
                    </Td>
                    <Td className="text-slate-600">
                      {d.note ?? '—'}
                      {d.error && (
                        <div className="mt-1 text-xs text-red-600">
                          {d.error}
                        </div>
                      )}
                    </Td>
                    <Td className="font-mono text-xs text-slate-500">
                      r{d.draftRevision}
                    </Td>
                    <Td className="text-xs text-slate-500">
                      {new Date(d.createdAt).toLocaleString()}
                    </Td>
                    <Td className="text-xs text-slate-500">
                      {d.activatedAt
                        ? new Date(d.activatedAt).toLocaleString()
                        : '—'}
                    </Td>
                    <Td>
                      {d.status === 'pending' ? (
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={forcingId === d.id}
                          onClick={() => void onForceFail(d.id)}
                        >
                          {forcingId === d.id ? 'Failing…' : 'Force fail'}
                        </Button>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </div>
      )}
    </div>
  );
}
