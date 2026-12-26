import { useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ReleaseSummary } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  SuccessBanner,
  TableHead,
  Td,
  Th,
  Tr,
} from '../components/ui';

export function RollbackPage() {
  const { data, error, loading, reload } = useLoad(() => api.releases.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [target, setTarget] = useState<ReleaseSummary | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const onConfirm = async () => {
    if (!target) return;
    setActionError(null);
    setMessage(null);
    try {
      const result = await api.rollback(target.release);
      setMessage(
        `Rolled back to release ${target.release} (new release ${result.release}).`
      );
      setTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Rollback failed');
      setTarget(null);
    }
  };

  const latestRelease = data?.[0]?.release;

  return (
    <div>
      <PageHeader
        title="Rollback"
        description="Publish a new release from any previous manifest."
        icon={<History size={18} />}
      />
      <ErrorBanner message={error ?? actionError} />
      <SuccessBanner message={message} />
      {loading ? (
        <LoadingState />
      ) : !data?.length ? (
        <EmptyState
          icon={<History size={20} />}
          title="No releases yet"
          description="Releases appear here once changes are published."
        />
      ) : (
        <DataTable>
          <TableHead>
            <tr>
              <Th>Release</Th>
              <Th>Created</Th>
              <Th>Contents</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </TableHead>
          <tbody>
            {data.map((r) => (
              <Tr key={r.release}>
                <Td className="font-mono font-medium text-slate-900">
                  #{r.release}{' '}
                  {r.release === latestRelease && (
                    <Badge tone="green">current</Badge>
                  )}
                </Td>
                <Td className="text-xs text-slate-500">
                  {new Date(r.createdAt).toLocaleString()}
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-700">
                      {r.routingConfigCount} routing configs
                    </span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-700">
                      {r.keyCount} keys
                    </span>
                    {r.hasEnforcements && (
                      <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-indigo-700">
                        enforcements
                      </span>
                    )}
                    {r.hasPrices && (
                      <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-emerald-700">
                        prices
                      </span>
                    )}
                  </div>
                </Td>
                <Td className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setTarget(r)}
                  >
                    <RotateCcw size={13} />
                    Rollback
                  </Button>
                </Td>
              </Tr>
            ))}
          </tbody>
        </DataTable>
      )}

      {target && (
        <ConfirmDialog
          title="Rollback release"
          message={`Publish a new release using manifest #${target.release}?`}
          confirmLabel="Confirm rollback"
          onConfirm={onConfirm}
          onCancel={() => setTarget(null)}
        />
      )}
    </div>
  );
}
