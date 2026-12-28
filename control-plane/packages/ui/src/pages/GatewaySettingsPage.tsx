import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Save, SlidersHorizontal } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { GatewaySettings } from '../lib/types';
import {
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  SuccessBanner,
} from '../components/ui';

type OverrideMode = 'inherit' | 'enabled' | 'disabled';

function modeFromValue(value: boolean | undefined): OverrideMode {
  if (value === undefined) return 'inherit';
  return value ? 'enabled' : 'disabled';
}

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

function SettingRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="font-medium text-slate-900">{value}</span>
    </div>
  );
}

export function GatewaySettingsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.gatewaySettings.get()
  );
  const [wsLockoutMode, setWsLockoutMode] = useState<OverrideMode>('inherit');
  const [wsDebugLogMode, setWsDebugLogMode] = useState<OverrideMode>('inherit');
  const [wsDebugSampleOverride, setWsDebugSampleOverride] = useState(false);
  const [wsDebugSampleRate, setWsDebugSampleRate] = useState('');
  const [wsTimeoutOverride, setWsTimeoutOverride] = useState(false);
  const [wsTimeout, setWsTimeout] = useState('');
  const [wsCacheOverride, setWsCacheOverride] = useState(false);
  const [wsCacheTtl, setWsCacheTtl] = useState('');
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const workspace = data.workspace ?? {};
    setWsLockoutMode(modeFromValue(workspace.gateway_lockout));
    setWsDebugLogMode(modeFromValue(workspace.debug_log));
    const hasSample = workspace.debug_log_sample_rate !== undefined;
    setWsDebugSampleOverride(hasSample);
    setWsDebugSampleRate(
      hasSample ? String(workspace.debug_log_sample_rate) : ''
    );
    const hasTimeout = workspace.request_timeout_ms !== undefined;
    setWsTimeoutOverride(hasTimeout);
    setWsTimeout(hasTimeout ? String(workspace.request_timeout_ms) : '');
    const hasCache = workspace.cache_ttl_ms !== undefined;
    setWsCacheOverride(hasCache);
    setWsCacheTtl(hasCache ? String(workspace.cache_ttl_ms) : '');
  }, [data]);

  const onSaveWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaved(null);
    const timeout = parsePositive(wsTimeout, 'Workspace timeout cap');
    if (wsTimeoutOverride && timeout.error) {
      setActionError(timeout.error);
      return;
    }
    const cache = parsePositive(wsCacheTtl, 'Workspace cache TTL cap');
    if (wsCacheOverride && cache.error) {
      setActionError(cache.error);
      return;
    }
    const sample = parseSampleRate(wsDebugSampleRate);
    if (wsDebugSampleOverride && wsDebugSampleRate.trim() === '') {
      setActionError(
        'Debug log sample rate is required when override is enabled'
      );
      return;
    }
    if (wsDebugSampleOverride && sample.error) {
      setActionError(sample.error);
      return;
    }
    const payload: GatewaySettings = {};
    if (wsLockoutMode !== 'inherit') {
      payload.gateway_lockout = wsLockoutMode === 'enabled';
    }
    if (wsDebugLogMode !== 'inherit') {
      payload.debug_log = wsDebugLogMode === 'enabled';
    }
    if (wsDebugSampleOverride && sample.value !== undefined) {
      payload.debug_log_sample_rate = sample.value;
    }
    if (wsTimeoutOverride) {
      payload.request_timeout_ms = Number(wsTimeout);
    }
    if (wsCacheOverride) {
      payload.cache_ttl_ms = Number(wsCacheTtl);
    }
    setSavingWorkspace(true);
    try {
      await api.gatewaySettings.putWorkspace(payload);
      setSaved('Workspace overrides saved to draft.');
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSavingWorkspace(false);
    }
  };

  const defaults = data?.defaults ?? {};
  const effective = data?.effective ?? {};
  const defaultValue = (key: keyof GatewaySettings, suffix = '') =>
    defaults[key] !== undefined ? `${defaults[key]}${suffix}` : 'Not set';

  return (
    <div>
      <PageHeader
        title="Gateway Settings"
        description="Workspace overrides of organization gateway defaults."
        icon={<SlidersHorizontal size={18} />}
      />
      <ErrorBanner message={error ?? actionError} />
      <SuccessBanner message={saved} />
      {loading && !data ? (
        <LoadingState />
      ) : (
        <div className="space-y-6">
          <Card>
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Effective for this workspace
            </div>
            <div className="mt-3 grid grid-cols-2 gap-4 text-sm sm:grid-cols-5">
              <div>
                <div className="text-xs text-slate-500">Gateway lockout</div>
                <div className="font-medium text-slate-900">
                  {effective.gateway_lockout ? 'Enabled' : 'Disabled'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Debug log</div>
                <div className="font-medium text-slate-900">
                  {effective.debug_log ? 'Enabled' : 'Disabled'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">
                  Debug log sample rate
                </div>
                <div className="font-medium text-slate-900">
                  {effective.debug_log_sample_rate !== undefined
                    ? String(effective.debug_log_sample_rate)
                    : effective.debug_log
                      ? '1 (default)'
                      : 'Not set'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">
                  Request timeout cap
                </div>
                <div className="font-medium text-slate-900">
                  {effective.request_timeout_ms !== undefined
                    ? `${effective.request_timeout_ms} ms`
                    : 'No cap'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Cache TTL cap</div>
                <div className="font-medium text-slate-900">
                  {effective.cache_ttl_ms !== undefined
                    ? `${effective.cache_ttl_ms} ms`
                    : 'No cap'}
                </div>
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card>
              <h2 className="text-sm font-semibold text-slate-900">
                Inherited from organization
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Read-only defaults. Use Workspace overrides to replace any field
                for this workspace.
              </p>
              <div className="mt-4 divide-y divide-slate-100">
                <SettingRow
                  label="Gateway lockout"
                  value={defaults.gateway_lockout ? 'Enabled' : 'Disabled'}
                />
                <SettingRow
                  label="Debug log"
                  value={defaults.debug_log ? 'Enabled' : 'Disabled'}
                />
                <SettingRow
                  label="Debug log sample rate"
                  value={
                    defaults.debug_log_sample_rate !== undefined
                      ? String(defaults.debug_log_sample_rate)
                      : defaults.debug_log
                        ? '1 (default)'
                        : 'Not set'
                  }
                />
                <SettingRow
                  label="Request timeout cap"
                  value={defaultValue('request_timeout_ms', ' ms')}
                />
                <SettingRow
                  label="Cache TTL cap"
                  value={defaultValue('cache_ttl_ms', ' ms')}
                />
              </div>
              <Link
                to="/org/gateway-defaults"
                className="mt-4 inline-flex text-xs font-medium text-sky-700 hover:text-sky-900"
              >
                Edit organization defaults →
              </Link>
            </Card>

            <Card>
              <h2 className="text-sm font-semibold text-slate-900">
                Workspace overrides
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Saved as draft. They apply to this workspace on the next
                deployment.
              </p>
              <form
                onSubmit={onSaveWorkspace}
                noValidate
                className="mt-5 space-y-4"
              >
                <Field label="Gateway lockout override">
                  <Select
                    value={wsLockoutMode}
                    onChange={(e) =>
                      setWsLockoutMode(e.target.value as OverrideMode)
                    }
                  >
                    <option value="inherit">
                      Inherit default (
                      {defaults.gateway_lockout ? 'enabled' : 'disabled'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </Select>
                </Field>
                <Field label="Debug log override">
                  <Select
                    value={wsDebugLogMode}
                    onChange={(e) =>
                      setWsDebugLogMode(e.target.value as OverrideMode)
                    }
                  >
                    <option value="inherit">
                      Inherit default (
                      {defaults.debug_log ? 'enabled' : 'disabled'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </Select>
                </Field>
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={wsDebugSampleOverride}
                      onChange={(e) =>
                        setWsDebugSampleOverride(e.target.checked)
                      }
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Debug log sample rate override
                  </label>
                  <Field label="Workspace debug log sample rate">
                    <Input
                      type="number"
                      min="0"
                      max="1"
                      step="0.01"
                      value={wsDebugSampleRate}
                      onChange={(e) => {
                        setWsDebugSampleRate(e.target.value);
                        if (e.target.value.trim() !== '') {
                          setWsDebugSampleOverride(true);
                        }
                      }}
                      placeholder="0–1"
                    />
                  </Field>
                  <p className="text-xs text-slate-500">
                    Organization default:{' '}
                    {defaults.debug_log_sample_rate !== undefined
                      ? String(defaults.debug_log_sample_rate)
                      : 'Not set'}
                  </p>
                </div>
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={wsTimeoutOverride}
                      onChange={(e) => setWsTimeoutOverride(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Override request timeout cap
                  </label>
                  {wsTimeoutOverride && (
                    <Field label="Workspace timeout cap (ms)">
                      <Input
                        type="number"
                        min="0"
                        value={wsTimeout}
                        onChange={(e) => setWsTimeout(e.target.value)}
                        placeholder="e.g. 30000"
                      />
                    </Field>
                  )}
                  <p className="text-xs text-slate-500">
                    Organization default:{' '}
                    {defaults.request_timeout_ms !== undefined
                      ? `${defaults.request_timeout_ms} ms`
                      : 'No cap'}
                  </p>
                </div>
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={wsCacheOverride}
                      onChange={(e) => setWsCacheOverride(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Override cache TTL cap
                  </label>
                  {wsCacheOverride && (
                    <Field label="Workspace cache TTL cap (ms)">
                      <Input
                        type="number"
                        min="0"
                        value={wsCacheTtl}
                        onChange={(e) => setWsCacheTtl(e.target.value)}
                        placeholder="e.g. 60000"
                      />
                    </Field>
                  )}
                  <p className="text-xs text-slate-500">
                    Organization default:{' '}
                    {defaults.cache_ttl_ms !== undefined
                      ? `${defaults.cache_ttl_ms} ms`
                      : 'No cap'}
                  </p>
                </div>
                <div className="border-t border-slate-100 pt-5">
                  <Button type="submit" disabled={savingWorkspace}>
                    <Save size={15} />
                    Save overrides
                  </Button>
                </div>
              </form>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
