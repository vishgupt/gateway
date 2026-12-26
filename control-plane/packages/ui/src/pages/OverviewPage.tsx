import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  CircleDollarSign,
  FileJson2,
  KeyRound,
  LayoutDashboard,
  Plug,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { ErrorBanner, LoadingState, PageHeader } from '../components/ui';

export function OverviewPage() {
  const { data, error, loading } = useLoad(() =>
    Promise.all([
      api.providers.list(),
      api.routingConfigs.list(),
      api.apiKeys.list(),
      api.policies.list(),
      api.modelPrices.list(),
      api.guardrails.list(),
    ])
  );

  const counts = data
    ? [
        {
          label: 'Providers',
          value: data[0].length,
          to: '/providers',
          icon: Plug,
        },
        {
          label: 'Routing Configs',
          value: data[1].length,
          to: '/routing-configs',
          icon: FileJson2,
        },
        {
          label: 'API Keys',
          value: data[2].length,
          to: '/api-keys',
          icon: KeyRound,
        },
        {
          label: 'Policies',
          value: data[3].length,
          to: '/policies',
          icon: ShieldCheck,
        },
        {
          label: 'Model Prices',
          value: data[4].length,
          to: '/model-prices',
          icon: CircleDollarSign,
        },
        {
          label: 'Guardrails',
          value: data[5].length,
          to: '/guardrails',
          icon: ShieldCheck,
        },
      ]
    : [];

  return (
    <div>
      <PageHeader
        title="Overview"
        description="A snapshot of this workspace's gateway configuration."
        icon={<LayoutDashboard size={18} />}
      />
      <ErrorBanner message={error} />
      {loading ? (
        <LoadingState />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {counts.map((c) => {
            const Icon = c.icon;
            return (
              <Link
                key={c.label}
                to={c.to}
                className="group rounded-xl border border-slate-200 bg-white p-5 shadow-card transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md"
              >
                <div className="flex items-start justify-between">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                    <Icon size={17} />
                  </div>
                  <ArrowUpRight
                    size={15}
                    className="text-slate-300 transition group-hover:text-indigo-400"
                  />
                </div>
                <div className="mt-4 text-2xl font-semibold tracking-tight text-slate-900">
                  {c.value}
                </div>
                <div className="mt-0.5 text-xs font-medium uppercase tracking-wider text-slate-500">
                  {c.label}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
