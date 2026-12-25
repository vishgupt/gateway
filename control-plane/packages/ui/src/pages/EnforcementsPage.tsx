import { useEffect, useState, type FormEvent } from 'react';
import { Save, SlidersHorizontal } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import {
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  LoadingState,
  PageHeader,
  SuccessBanner,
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
      <PageHeader
        title="Enforcements"
        description="Workspace-wide guardrails applied to every gateway request."
        icon={<SlidersHorizontal size={18} />}
      />
      <ErrorBanner message={error ?? actionError} />
      <SuccessBanner message={saved ? 'Enforcements saved.' : null} />
      {loading ? (
        <LoadingState />
      ) : (
        <Card className="max-w-2xl">
          <form onSubmit={onSubmit} className="space-y-5">
            <div className="space-y-2.5">
              <Toggle
                checked={lockout}
                onChange={setLockout}
                label="Gateway lockout"
                description="Block all requests in this workspace until disabled."
              />
              <Toggle
                checked={debugLog}
                onChange={setDebugLog}
                label="Debug log"
                description="Emit verbose request diagnostics to workspace logs."
              />
            </div>
            <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2">
              <Field label="Request timeout cap (ms)">
                <Input
                  type="number"
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(e.target.value)}
                  placeholder="e.g. 30000"
                />
              </Field>
              <Field label="Cache TTL cap (ms)">
                <Input
                  type="number"
                  value={cacheTtlMs}
                  onChange={(e) => setCacheTtlMs(e.target.value)}
                  placeholder="e.g. 60000"
                />
              </Field>
            </div>
            <div className="border-t border-slate-100 pt-5">
              <Button type="submit" disabled={saving}>
                <Save size={15} />
                Save enforcements
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
