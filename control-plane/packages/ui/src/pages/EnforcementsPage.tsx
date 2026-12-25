import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import {
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  PageHeader,
  Toggle,
} from '../components/ui';

export function EnforcementsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.enforcements.get()
  );
  const [lockout, setLockout] = useState(false);
  const [debugLog, setDebugLog] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState('');
  const [cacheTtlMs, setCacheTtlMs] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!data) return;
    setLockout(Boolean(data.gateway_lockout));
    setDebugLog(Boolean(data.debug_log));
    setTimeoutMs(
      data.request_timeout_ms !== undefined
        ? String(data.request_timeout_ms)
        : ''
    );
    setCacheTtlMs(
      data.cache_ttl_ms !== undefined ? String(data.cache_ttl_ms) : ''
    );
  }, [data]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaved(false);
    setSaving(true);
    try {
      await api.enforcements.put({
        gateway_lockout: lockout,
        debug_log: debugLog,
        ...(timeoutMs ? { request_timeout_ms: Number(timeoutMs) } : {}),
        ...(cacheTtlMs ? { cache_ttl_ms: Number(cacheTtlMs) } : {}),
      });
      setSaved(true);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader title="Enforcements" />
      <ErrorBanner message={error ?? actionError} />
      {saved && (
        <div className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
          Enforcements saved.
        </div>
      )}
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : (
        <Card className="max-w-xl">
          <form onSubmit={onSubmit} className="space-y-4">
            <Toggle
              checked={lockout}
              onChange={setLockout}
              label="Gateway lockout"
            />
            <Toggle
              checked={debugLog}
              onChange={setDebugLog}
              label="Debug log"
            />
            <Field label="Request timeout cap (ms)">
              <Input
                type="number"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
              />
            </Field>
            <Field label="Cache TTL cap (ms)">
              <Input
                type="number"
                value={cacheTtlMs}
                onChange={(e) => setCacheTtlMs(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={saving}>
              Save enforcements
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
