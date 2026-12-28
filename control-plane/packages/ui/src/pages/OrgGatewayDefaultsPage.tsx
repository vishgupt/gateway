import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Save, SlidersHorizontal } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useScope } from '../lib/scope';
import type { GatewaySettings } from '../lib/types';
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

function parsePositive(
  value: string,
  label: string
): { value?: number; error?: string } {
  if (value.trim() === '') return {};
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { error: `${label} must be greater than 0` };
  }
  return { value: parsed };
}

function parseSampleRate(value: string): { value?: number; error?: string } {
  if (value.trim() === '') return {};
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return { error: 'Debug log sample rate must be between 0 and 1' };
  }
  return { value: parsed };
}

export function OrgGatewayDefaultsPage() {
  const { selectedOrgId, selectedOrganization } = useScope();
  const { data, error, loading, reload } = useLoad(
    () =>
      selectedOrgId
        ? api.organizations.getGatewaySettings(selectedOrgId)
        : Promise.resolve(null),
    [selectedOrgId]
  );
  const [lockout, setLockout] = useState(false);
  const [debugLog, setDebugLog] = useState(false);
  const [debugLogSampleRate, setDebugLogSampleRate] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('');
  const [cacheTtlMs, setCacheTtlMs] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const defaults = data.defaults ?? {};
    setLockout(Boolean(defaults.gateway_lockout));
    setDebugLog(Boolean(defaults.debug_log));
    setDebugLogSampleRate(
      defaults.debug_log_sample_rate !== undefined
        ? String(defaults.debug_log_sample_rate)
        : ''
    );
    setTimeoutMs(
      defaults.request_timeout_ms !== undefined
        ? String(defaults.request_timeout_ms)
        : ''
    );
    setCacheTtlMs(
      defaults.cache_ttl_ms !== undefined ? String(defaults.cache_ttl_ms) : ''
    );
  }, [data]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedOrgId) return;
    setActionError(null);
    setSaved(null);
    const timeout = parsePositive(timeoutMs, 'Request timeout cap');
    if (timeout.error) {
      setActionError(timeout.error);
      return;
    }
    const cache = parsePositive(cacheTtlMs, 'Cache TTL cap');
    if (cache.error) {
      setActionError(cache.error);
      return;
    }
    const sample = parseSampleRate(debugLogSampleRate);
    if (sample.error) {
      setActionError(sample.error);
      return;
    }
    const payload: GatewaySettings = {
      gateway_lockout: lockout,
      debug_log: debugLog,
      ...(sample.value !== undefined
        ? { debug_log_sample_rate: sample.value }
        : {}),
      ...(timeout.value !== undefined
        ? { request_timeout_ms: timeout.value }
        : {}),
      ...(cache.value !== undefined ? { cache_ttl_ms: cache.value } : {}),
    };
    setSaving(true);
    try {
      await api.organizations.putGatewaySettings(selectedOrgId, payload);
      setSaved('Organization defaults saved.');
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
        title="Gateway Defaults"
        description={`Organization-wide defaults for ${selectedOrganization?.name ?? 'this organization'}.`}
        icon={<SlidersHorizontal size={18} />}
      />
      <ErrorBanner message={error ?? actionError} />
      <SuccessBanner message={saved} />
      {loading && !data ? (
        <LoadingState />
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Card className="xl:col-span-2">
            <form onSubmit={onSubmit} noValidate className="space-y-5">
              <div className="space-y-2.5">
                <Toggle
                  checked={lockout}
                  onChange={setLockout}
                  label="Gateway lockout"
                  description="Block requests in workspaces that inherit this default."
                />
                <Toggle
                  checked={debugLog}
                  onChange={setDebugLog}
                  label="Debug log"
                  description="Enable verbose request diagnostics by default."
                />
              </div>
              <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2">
                <Field label="Debug log sample rate">
                  <Input
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    value={debugLogSampleRate}
                    onChange={(e) => setDebugLogSampleRate(e.target.value)}
                    placeholder="0–1"
                  />
                </Field>
                <Field label="Request timeout cap (ms)">
                  <Input
                    type="number"
                    min="0"
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(e.target.value)}
                    placeholder="No cap"
                  />
                </Field>
                <Field label="Cache TTL cap (ms)">
                  <Input
                    type="number"
                    min="0"
                    value={cacheTtlMs}
                    onChange={(e) => setCacheTtlMs(e.target.value)}
                    placeholder="No cap"
                  />
                </Field>
              </div>
              <div className="border-t border-slate-100 pt-5">
                <Button type="submit" disabled={saving || !selectedOrgId}>
                  <Save size={15} />
                  Save organization defaults
                </Button>
              </div>
            </form>
          </Card>
          <Card>
            <h2 className="text-sm font-semibold text-slate-900">Impact</h2>
            <p className="mt-1 text-xs text-slate-500">
              Organization defaults are inherited by every workspace unless it
              overrides a field.
            </p>
            <div className="mt-4 space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Workspaces</span>
                <span className="font-semibold text-slate-900">
                  {data?.workspaceCount ?? 0}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">With overrides</span>
                <span className="font-semibold text-slate-900">
                  {data?.overrideCount ?? 0}
                </span>
              </div>
            </div>
            <div className="mt-4 rounded-lg border border-sky-100 bg-sky-50/60 p-3 text-xs text-sky-800">
              Changes apply to each workspace on its next deployment. Workspace
              overrides always win.
            </div>
            <Link
              to="/org/workspaces"
              className="mt-4 inline-flex text-xs font-medium text-sky-700 hover:text-sky-900"
            >
              Manage workspaces →
            </Link>
          </Card>
        </div>
      )}
    </div>
  );
}
