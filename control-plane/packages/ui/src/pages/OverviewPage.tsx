import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { Card, ErrorBanner, PageHeader } from '../components/ui';

export function OverviewPage() {
  const { data, error, loading } = useLoad(() =>
    Promise.all([
      api.providers.list(),
      api.configs.list(),
      api.apiKeys.list(),
      api.policies.list(),
      api.modelPrices.list(),
    ])
  );

  const counts = data
    ? [
        { label: 'Providers', value: data[0].length, to: '/providers' },
        { label: 'Configs', value: data[1].length, to: '/configs' },
        { label: 'API Keys', value: data[2].length, to: '/api-keys' },
        { label: 'Policies', value: data[3].length, to: '/policies' },
        { label: 'Model Prices', value: data[4].length, to: '/model-prices' },
      ]
    : [];

  return (
    <div>
      <PageHeader title="Overview" />
      <ErrorBanner message={error} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
          {counts.map((c) => (
            <Link key={c.label} to={c.to}>
              <Card className="hover:border-gray-400">
                <div className="text-xs uppercase tracking-wide text-gray-500">
                  {c.label}
                </div>
                <div className="mt-2 text-2xl font-semibold">{c.value}</div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
