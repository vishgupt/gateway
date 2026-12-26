import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  FolderKanban,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useScope } from '../lib/scope';
import {
  Button,
  ErrorBanner,
  LoadingState,
  PageHeader,
} from '../components/ui';

export function OrgOverviewPage() {
  const { selectedOrgId, selectedOrganization, orgWorkspaces, openWorkspace } =
    useScope();
  const [openingId, setOpeningId] = useState<string | null>(null);
  const settings = useLoad(
    () =>
      selectedOrgId
        ? api.organizations.getGatewaySettings(selectedOrgId)
        : Promise.resolve(null),
    [selectedOrgId]
  );

  const defaults = settings.data?.defaults ?? {};
  const defaultEntries = Object.entries(defaults).filter(
    ([, value]) => value !== undefined
  );

  return (
    <div>
      <PageHeader
        title={selectedOrganization?.name ?? 'Organization Overview'}
        description="Workspace inventory and organization-wide gateway defaults."
        icon={<Building2 size={18} />}
      />
      <ErrorBanner message={settings.error} />
      {settings.loading && !settings.data ? (
        <LoadingState />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Link
              to="/org/workspaces"
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-card transition hover:border-sky-200"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
                <FolderKanban size={17} />
              </div>
              <div className="mt-4 text-2xl font-semibold text-slate-900">
                {orgWorkspaces.length}
              </div>
              <div className="mt-0.5 text-xs font-medium uppercase tracking-wider text-slate-500">
                Workspaces
              </div>
            </Link>
            <Link
              to="/org/gateway-defaults"
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-card transition hover:border-sky-200"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
                <SlidersHorizontal size={17} />
              </div>
              <div className="mt-4 text-sm font-semibold text-slate-900">
                {defaultEntries.length > 0
                  ? defaultEntries
                      .map(([key, value]) => `${key}: ${String(value)}`)
                      .join(' · ')
                  : 'No gateway defaults set'}
              </div>
              <div className="mt-1 text-xs font-medium uppercase tracking-wider text-slate-500">
                Gateway defaults
              </div>
            </Link>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Workspaces
              </h2>
              <Link
                to="/org/workspaces"
                className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50"
              >
                Manage
              </Link>
            </div>
            {!orgWorkspaces.length ? (
              <p className="mt-3 text-sm text-slate-500">
                No workspaces yet. Create one in Workspaces to start deploying
                configurations.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-slate-100">
                {orgWorkspaces.map((w) => (
                  <div
                    key={w.id}
                    className="flex items-center justify-between gap-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FolderKanban size={15} className="text-slate-400" />
                      <div>
                        <div className="truncate text-sm font-medium text-slate-900">
                          {w.name}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {w.organizationName}
                        </div>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={openingId === w.id}
                      onClick={async () => {
                        setOpeningId(w.id);
                        try {
                          await openWorkspace(w);
                        } finally {
                          setOpeningId(null);
                        }
                      }}
                    >
                      Open
                      <ArrowRight size={13} />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
