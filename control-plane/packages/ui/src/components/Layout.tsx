import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Building2,
  ChevronRight,
  CircleDollarSign,
  FileJson2,
  FolderKanban,
  Globe,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Plug,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useOptionalDeploy } from '../lib/deploy';
import { useScope, type ScopeView } from '../lib/scope';
import { ScopeSwitcher } from './ScopeSwitcher';
import { ScopeBar } from './ScopeBar';
import { Badge, Button, Select, cn } from './ui';

const navByView: Record<
  ScopeView,
  Array<{
    label: string;
    items: Array<{ to: string; label: string; icon: any }>;
  }>
> = {
  global: [
    {
      label: 'Platform',
      items: [
        { to: '/global/overview', label: 'Overview', icon: LayoutDashboard },
        {
          to: '/global/organizations',
          label: 'Organizations',
          icon: Building2,
        },
        {
          to: '/global/model-prices',
          label: 'Model Prices',
          icon: CircleDollarSign,
        },
      ],
    },
  ],
  organization: [
    {
      label: 'Organization',
      items: [
        { to: '/org/overview', label: 'Overview', icon: LayoutDashboard },
        { to: '/org/workspaces', label: 'Workspaces', icon: FolderKanban },
        {
          to: '/org/gateway-defaults',
          label: 'Gateway Defaults',
          icon: SlidersHorizontal,
        },
      ],
    },
  ],
  workspace: [
    {
      label: 'Workspace',
      items: [
        { to: '/workspace/overview', label: 'Overview', icon: LayoutDashboard },
        { to: '/workspace/deployments', label: 'Deployments', icon: Rocket },
      ],
    },
    {
      label: 'Configuration',
      items: [
        {
          to: '/workspace/routing-configs',
          label: 'Routing Configs',
          icon: FileJson2,
        },
        {
          to: '/workspace/guardrails',
          label: 'Guardrails',
          icon: ShieldCheck,
        },
        { to: '/workspace/providers', label: 'Providers', icon: Plug },
        { to: '/workspace/api-keys', label: 'API Keys', icon: KeyRound },
      ],
    },
    {
      label: 'Governance',
      items: [
        {
          to: '/workspace/policies',
          label: 'Policies',
          icon: SlidersHorizontal,
        },
        {
          to: '/workspace/gateway-settings',
          label: 'Gateway Settings',
          icon: SlidersHorizontal,
        },
      ],
    },
  ],
};

const scopeLabels: Record<ScopeView, string> = {
  global: 'Global',
  organization: 'Organization',
  workspace: 'Workspace',
};

const scopeText: Record<ScopeView, string> = {
  global: 'text-indigo-700',
  organization: 'text-sky-700',
  workspace: 'text-emerald-700',
};

function BrandMark({ className = '' }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm shadow-indigo-950/40',
        className
      )}
    >
      <Zap size={16} strokeWidth={2.4} />
    </div>
  );
}

export function Layout() {
  const { auth, organization, organizations, workspace, logout } = useAuth();
  const {
    view,
    selectedOrgId,
    selectedOrganization,
    selectOrg,
    selectWorkspace,
    orgWorkspaces,
  } = useScope();
  const location = useLocation();
  const deployCtx = useOptionalDeploy();
  const [switching, setSwitching] = useState(false);
  const navSections = navByView[view];
  const allItems = navSections.flatMap((s) => s.items);
  const currentItem = allItems.find((i) => location.pathname === i.to);
  const contextName =
    view === 'organization'
      ? selectedOrganization?.name ?? organization?.name
      : view === 'workspace'
        ? workspace?.name
        : null;

  const onOrgChange = async (orgId: string) => {
    setSwitching(true);
    try {
      await selectOrg(orgId);
    } finally {
      setSwitching(false);
    }
  };

  const onWorkspaceChange = async (workspaceId: string) => {
    if (workspaceId === auth?.workspaceId) return;
    setSwitching(true);
    try {
      await selectWorkspace(workspaceId);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-slate-800/80 bg-slate-950 md:flex">
        <div className="flex h-16 items-center gap-3 border-b border-white/5 px-5">
          <BrandMark />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-white">
              Gateway
            </div>
            <div className="text-[11px] font-medium tracking-wide text-slate-400">
              Control Plane
            </div>
          </div>
        </div>

        <div className="border-b border-white/5 px-3 py-3">
          <ScopeSwitcher />
        </div>

        <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5">
          {navSections.map((section) => (
            <div key={section.label}>
              <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                {section.label}
              </div>
              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      className={({ isActive }) =>
                        cn(
                          'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                          isActive
                            ? 'bg-indigo-500/15 text-white shadow-[inset_0_0_0_1px_rgba(99,102,241,0.35)]'
                            : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon
                            size={16}
                            className={
                              isActive ? 'text-indigo-300' : 'text-slate-500'
                            }
                          />
                          {item.label}
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-white/5 p-3">
          <div className="rounded-xl bg-white/5 p-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-slate-200">
                {view === 'global' ? (
                  <Globe size={15} />
                ) : view === 'organization' ? (
                  <Building2 size={15} />
                ) : (
                  <FolderKanban size={15} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-white">
                  {view === 'global'
                    ? 'Platform'
                    : view === 'organization'
                      ? selectedOrganization?.name ?? 'Organization'
                      : organization?.name ?? 'Organization'}
                </div>
                <div className="truncate text-[11px] text-slate-400">
                  {view === 'workspace'
                    ? workspace?.name ?? 'Workspace'
                    : auth?.role ?? 'admin'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-h-screen flex-col md:pl-60">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/85 backdrop-blur">
          <div className="flex min-h-16 flex-wrap items-center gap-2 px-4 py-2 md:px-8">
            <div className="flex items-center gap-2 md:hidden">
              <BrandMark />
              <span className="text-sm font-semibold text-slate-900">
                Gateway
              </span>
            </div>
            <div className="hidden min-w-0 items-center gap-1.5 text-sm md:flex">
              <span className="text-slate-400">Console</span>
              <ChevronRight size={14} className="text-slate-300" />
              <span className={cn('font-medium', scopeText[view])}>
                {scopeLabels[view]}
              </span>
              {contextName && (
                <>
                  <ChevronRight size={14} className="text-slate-300" />
                  <span className="max-w-40 truncate text-slate-600">
                    {contextName}
                  </span>
                </>
              )}
              <ChevronRight size={14} className="text-slate-300" />
              <span className="font-medium text-slate-900">
                {currentItem?.label ?? 'Overview'}
              </span>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {view !== 'global' && (
                <div>
                  <span className="mb-0.5 hidden text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:block">
                    Organization
                  </span>
                  <Select
                    aria-label="Organization"
                    className="w-32 sm:w-40"
                    value={selectedOrgId ?? ''}
                    disabled={switching}
                    onChange={(e) => {
                      void onOrgChange(e.target.value);
                    }}
                  >
                    {organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              {view === 'workspace' && (
                <div>
                  <span className="mb-0.5 hidden text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:block">
                    Workspace
                  </span>
                  <Select
                    aria-label="Workspace"
                    className="w-36 sm:w-44"
                    value={auth?.workspaceId ?? ''}
                    disabled={switching}
                    onChange={(e) => {
                      void onWorkspaceChange(e.target.value);
                    }}
                  >
                    {orgWorkspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              {view === 'workspace' && deployCtx?.status && (
                <div className="hidden items-center gap-1.5 lg:flex">
                  {deployCtx.status.active ? (
                    <Badge tone="green">
                      Live v{deployCtx.status.active.version}
                    </Badge>
                  ) : (
                    <Badge tone="gray">Not deployed</Badge>
                  )}
                  {deployCtx.status.pendingChanges && (
                    <Badge tone="amber">Draft changes</Badge>
                  )}
                </div>
              )}
              {view === 'workspace' && deployCtx && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={deployCtx.deploying || deployCtx.loading}
                  onClick={() => {
                    void deployCtx.deploy().catch(() => {});
                  }}
                  title={deployCtx.error ?? undefined}
                >
                  <Rocket size={14} />
                  {deployCtx.deploying ? 'Deploying…' : 'Deploy'}
                </Button>
              )}
              {auth && (
                <Badge tone="indigo" className="hidden xl:inline-flex">
                  {auth.role}
                </Badge>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={logout}
                className="hidden sm:inline-flex"
              >
                <LogOut size={14} />
                Logout
              </Button>
            </div>
          </div>

          <div className="border-t border-slate-100 px-3 py-2 md:hidden">
            <ScopeSwitcher />
            <nav className="mt-2 flex gap-1 overflow-x-auto">
              {allItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) =>
                      cn(
                        'flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
                        isActive
                          ? 'bg-indigo-50 text-indigo-700'
                          : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                      )
                    }
                  >
                    <Icon size={13} />
                    {item.label}
                  </NavLink>
                );
              })}
            </nav>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8">
          <ScopeBar />
          <Outlet />
        </main>
      </div>
    </div>
  );
}
