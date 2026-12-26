import { useEffect, useState, type FormEvent } from 'react';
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
  Toggle,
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

export function GatewaySettingsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.gatewaySettings.get()
  );
  const [defaultLockout, setDefaultLockout] = useState(false);
  const [defaultDebugLog, setDefaultDebugLog] = useState(false);
  const [defaultTimeout, setDefaultTimeout] = useState('');
  const [defaultCacheTtl, setDefaultCacheTtl] = useState('');
  const [wsLockoutMode, setWsLockoutMode] = useState<OverrideMode>('inherit');
  const [wsDebugLogMode, setWsDebugLogMode] = useState<OverrideMode>('inherit');
  const [wsTimeoutOverride, setWsTimeoutOverride] = useState(false);
  const [wsTimeout, setWsTimeout] = useState('');
  const [wsCacheOverride, setWsCacheOverride] = useState(false);
  const [wsCacheTtl, setWsCacheTtl] = useState('');
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const defaults = data.defaults ?? {};
    const workspace = data.workspace ?? {};
    setDefaultLockout(Boolean(defaults.gateway_lockout));
    setDefaultDebugLog(Boolean(defaults.debug_log));
    setDefaultTimeout(
      defaults.request_timeout_ms !== undefined
        ? String(defaults.request_timeout_ms)
        : ''
    );
    setDefaultCacheTtl(
      defaults.cache_ttl_ms !== undefined ? String(defaults.cache_ttl_ms) : ''
    );
    setWsLockoutMode(modeFromValue(workspace.gateway_lockout));
    setWsDebugLogMode(modeFromValue(workspace.debug_log));
    const hasTimeout = workspace.request_timeout_ms !== undefined;
    setWsTimeoutOverride(hasTimeout);
    setWsTimeout(hasTimeout ? String(workspace.request_timeout_ms) : '');
    const hasCache = workspace.cache_ttl_ms !== undefined;
    setWsCacheOverride(hasCache);
    setWsCacheTtl(hasCache ? String(workspace.cache_ttl_ms) : '');
  }, [data]);

  const onSaveDefaults = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaved(null);
    const timeout = parsePositive(defaultTimeout, 'Request timeout cap');
    if (timeout.error) {
      setActionError(timeout.error);
      return;
    }
    const cache = parsePositive(defaultCacheTtl, 'Cache TTL cap');
    if (cache.error) {
      setActionError(cache.error);
      return;
    }
    const payload: GatewaySettings = {
      gateway_lockout: defaultLockout,
      debug_log: defaultDebugLog,
      ...(timeout.value !== undefined
        ? { request_timeout_ms: timeout.value }
        : {}),
      ...(cache.value !== undefined ? { cache_ttl_ms: cache.value } : {}),
    };
    setSavingDefaults(true);
    try {
      await api.gatewaySettings.putDefaults(payload);
      setSaved('Organization defaults saved.');
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSavingDefaults(false);
    }
  };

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
    const payload: GatewaySettings = {};
    if (wsLockoutMode !== 'inherit') {
      payload.gateway_lockout = wsLockoutMode === 'enabled';
    }
    if (wsDebugLogMode !== 'inherit') {
      payload.debug_log = wsDebugLogMode === 'enabled';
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
      setSaved('Workspace overrides saved.');
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSavingWorkspace(false);
    }
  };

  const effective = data?.effective ?? {};

  return (
    <div>
      <PageHeader
        title="Gateway Settings"
        description="Organization defaults with per-workspace overrides. Changes apply on the next deployment."
        icon={<SlidersHorizontal size={18} />}
      />
      <ErrorBanner message={error ?? actionError} />
      <SuccessBanner message={saved} />
      {loading ? (
        <LoadingState />
      ) : (
        <div className="space-y-6">
          <Card>
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Effective for this workspace
            </div>
            <div className="mt-3 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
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
                Organization defaults
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Applied to every workspace in this organization unless
                overridden.
              </p>
              <form onSubmit={onSaveDefaults} className="mt-5 space-y-5">
                <div className="space-y-2.5">
                  <Toggle
                    checked={defaultLockout}
                    onChange={setDefaultLockout}
                    label="Gateway lockout"
                    description="Block all requests in workspaces that inherit this default."
                  />
                  <Toggle
                    checked={defaultDebugLog}
                    onChange={setDefaultDebugLog}
                    label="Debug log"
                    description="Enable verbose request diagnostics by default."
                  />
                </div>
                <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2">
                  <Field label="Request timeout cap (ms)">
                    <Input
                      type="number"
                      min="0"
                      value={defaultTimeout}
                      onChange={(e) => setDefaultTimeout(e.target.value)}
                      placeholder="No cap"
                    />
                  </Field>
                  <Field label="Cache TTL cap (ms)">
                    <Input
                      type="number"
                      min="0"
                      value={defaultCacheTtl}
                      onChange={(e) => setDefaultCacheTtl(e.target.value)}
                      placeholder="No cap"
                    />
                  </Field>
                </div>
                <div className="border-t border-slate-100 pt-5">
                  <Button type="submit" disabled={savingDefaults}>
                    <Save size={15} />
                    Save defaults
                  </Button>
                </div>
              </form>
            </Card>

            <Card>
              <h2 className="text-sm font-semibold text-slate-900">
                Workspace overrides
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Only fields set here replace organization defaults for this
                workspace. Saved as draft until deployed.
              </p>
              <form onSubmit={onSaveWorkspace} className="mt-5 space-y-4">
                <Field label="Gateway lockout override">
                  <Select
                    value={wsLockoutMode}
                    onChange={(e) =>
                      setWsLockoutMode(e.target.value as OverrideMode)
                    }
                  >
                    <option value="inherit">
                      Inherit default ({defaultLockout ? 'enabled' : 'disabled'}
                      )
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
                      {defaultDebugLog ? 'enabled' : 'disabled'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </Select>
                </Field>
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
                    Default:{' '}
                    {defaultTimeout ? `${defaultTimeout} ms` : 'No cap'}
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
                    Default:{' '}
                    {defaultCacheTtl ? `${defaultCacheTtl} ms` : 'No cap'}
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
