import { Link } from 'react-router-dom';
import { Building2, CircleDollarSign, FolderKanban, Globe } from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { ErrorBanner, LoadingState, PageHeader } from '../components/ui';

export function GlobalOverviewPage() {
  const { data, error, loading } = useLoad(() =>
    Promise.all([
      api.organizations.list(),
      api.workspaces.list(),
      api.modelPrices.list(),
    ])
  );
  const orgs = data?.[0] ?? [];
  const workspaces = data?.[1] ?? [];
  const prices = data?.[2] ?? [];

  const cards = data
    ? [
        {
          label: 'Organizations',
          value: orgs.length,
          to: '/global/organizations',
          icon: Building2,
          hint: 'Tenants on this gateway',
        },
        {
          label: 'Workspaces',
          value: workspaces.length,
          to: '/global/organizations',
          icon: FolderKanban,
          hint: 'Across all organizations',
        },
        {
          label: 'Global Model Prices',
          value: prices.length,
          to: '/global/model-prices',
          icon: CircleDollarSign,
          hint: 'Shared pricing catalog',
        },
      ]
    : [];

  return (
    <div>
      <PageHeader
        title="Global Overview"
        description="Platform-wide organizations and shared pricing catalog."
        icon={<Globe size={18} />}
      />
      <ErrorBanner message={error} />
      {loading ? (
        <LoadingState />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {cards.map((c) => {
              const Icon = c.icon;
              return (
                <Link
                  key={c.label}
                  to={c.to}
                  className="group rounded-xl border border-slate-200 bg-white p-5 shadow-card transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                    <Icon size={17} />
                  </div>
                  <div className="mt-4 text-2xl font-semibold tracking-tight text-slate-900">
                    {c.value}
                  </div>
                  <div className="mt-0.5 text-xs font-medium uppercase tracking-wider text-slate-500">
                    {c.label}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">{c.hint}</div>
                </Link>
              );
            })}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <h2 className="text-sm font-semibold text-slate-900">
              Scope guide
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
              <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 p-3">
                <div className="font-medium text-indigo-900">Global</div>
                <p className="mt-1 text-xs text-indigo-800/80">
                  All organizations, platform organizations directory, and the
                  shared model price catalog.
                </p>
              </div>
              <div className="rounded-lg border border-sky-100 bg-sky-50/50 p-3">
                <div className="font-medium text-sky-900">Organization</div>
                <p className="mt-1 text-xs text-sky-800/80">
                  Workspaces and default gateway settings inherited by every
                  workspace in the selected organization.
                </p>
              </div>
              <div className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-3">
                <div className="font-medium text-emerald-900">Workspace</div>
                <p className="mt-1 text-xs text-emerald-800/80">
                  Routing configs, guardrails, providers, keys, and policies as
                  drafts. Deploy creates a live immutable version.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
