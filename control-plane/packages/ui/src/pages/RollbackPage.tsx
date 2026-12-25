import { useState } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ReleaseSummary } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  PageHeader,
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
      <PageHeader title="Rollback" />
      <ErrorBanner message={error ?? actionError} />
      {message && (
        <div className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
          {message}
        </div>
      )}
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No releases yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Release</th>
                <th className="p-3">Created</th>
                <th className="p-3">Contents</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr
                  key={r.release}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">
                    #{r.release}{' '}
                    {r.release === latestRelease && (
                      <Badge tone="green">current</Badge>
                    )}
                  </td>
                  <td className="p-3 text-xs text-gray-600">
                    {new Date(r.createdAt).toLocaleString()}
                  </td>
                  <td className="p-3 text-xs">
                    {r.configCount} configs · {r.keyCount} keys
                    {r.hasEnforcements ? ' · enforcements' : ''}
                    {r.hasPrices ? ' · prices' : ''}
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => setTarget(r)}>
                      Rollback
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
