import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Building2,
  ChevronRight,
  CircleDollarSign,
  FileJson2,
  FolderKanban,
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
import { Badge, Button, Select, cn } from './ui';

const navSections = [
  {
    label: 'Platform',
    items: [
      { to: '/overview', label: 'Overview', icon: LayoutDashboard },
      { to: '/deployments', label: 'Deployments', icon: Rocket },
    ],
  },
  {
    label: 'Tenancy',
    items: [
      { to: '/organizations', label: 'Organizations', icon: Building2 },
      { to: '/workspaces', label: 'Workspaces', icon: FolderKanban },
    ],
  },
  {
    label: 'Gateway',
    items: [
      { to: '/providers', label: 'Providers', icon: Plug },
      { to: '/routing-configs', label: 'Routing Configs', icon: FileJson2 },
      { to: '/guardrails', label: 'Guardrails', icon: ShieldCheck },
      { to: '/api-keys', label: 'API Keys', icon: KeyRound },
    ],
  },
  {
    label: 'Governance',
    items: [
      { to: '/policies', label: 'Policies', icon: SlidersHorizontal },
      { to: '/model-prices', label: 'Model Prices', icon: CircleDollarSign },
      {
        to: '/gateway-settings',
        label: 'Gateway Settings',
        icon: SlidersHorizontal,
      },
    ],
  },
];

const allItems = navSections.flatMap((s) => s.items);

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
  const {
    auth,
    organization,
    organizations,
    workspaces,
    switchWorkspace,
    logout,
  } = useAuth();
  const location = useLocation();
  const deployCtx = useOptionalDeploy();
  const [switching, setSwitching] = useState(false);
  const currentItem = allItems.find((i) => location.pathname === i.to);

  const rememberedOrg =
    (typeof localStorage !== 'undefined' &&
      localStorage.getItem('portkey_admin_org_id')) ||
    '';
  const activeOrgId =
    organization?.id ||
    (organizations.some((o) => o.id === rememberedOrg)
      ? rememberedOrg
      : organizations[0]?.id ?? '');
  const orgWorkspaces = workspaces.filter(
    (w) => w.organizationId === activeOrgId
  );

  const onOrgChange = async (orgId: string) => {
    localStorage.setItem('portkey_admin_org_id', orgId);
    const list = workspaces.filter((w) => w.organizationId === orgId);
    if (!list.length) return;
    const target = list.find((w) => w.id === auth?.workspaceId) ?? list[0];
    if (target.id !== auth?.workspaceId) {
      setSwitching(true);
      try {
        await switchWorkspace(target.id);
      } finally {
        setSwitching(false);
      }
    }
  };

  const onWorkspaceChange = async (workspaceId: string) => {
    if (workspaceId === auth?.workspaceId) return;
    setSwitching(true);
    try {
      await switchWorkspace(workspaceId);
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
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-xs font-semibold text-slate-200">
                {organization?.name?.slice(0, 1).toUpperCase() ?? 'G'}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-white">
                  {organization?.name ?? 'No organization'}
                </div>
                <div className="truncate text-[11px] text-slate-400">
                  {auth?.role ?? 'admin'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-h-screen flex-col md:pl-60">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/85 backdrop-blur">
          <div className="flex h-16 items-center gap-3 px-4 md:px-8">
            <div className="flex items-center gap-2 md:hidden">
              <BrandMark />
              <span className="text-sm font-semibold text-slate-900">
                Gateway
              </span>
            </div>
            <div className="hidden items-center gap-1.5 text-sm md:flex">
              <span className="text-slate-400">Console</span>
              <ChevronRight size={14} className="text-slate-300" />
              <span className="font-medium text-slate-900">
                {currentItem?.label ?? 'Overview'}
              </span>
            </div>

            <div className="ml-auto flex items-center gap-2">
              <div className="flex items-center gap-2">
                <div>
                  <span className="mb-0.5 hidden text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:block">
                    Organization
                  </span>
                  <Select
                    aria-label="Organization"
                    className="w-36 sm:w-44"
                    value={activeOrgId}
                    onChange={(e) => onOrgChange(e.target.value)}
                  >
                    {organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <span className="mb-0.5 hidden text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:block">
                    Workspace
                  </span>
                  <Select
                    aria-label="Workspace"
                    className="w-40 sm:w-48"
                    value={auth?.workspaceId ?? ''}
                    disabled={switching}
                    onChange={(e) => onWorkspaceChange(e.target.value)}
                  >
                    {orgWorkspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              {deployCtx?.status && (
                <div className="hidden items-center gap-1.5 md:flex">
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
              {deployCtx && (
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
                <Badge tone="indigo" className="hidden lg:inline-flex">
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

          <div className="border-t border-slate-100 md:hidden">
            <nav className="flex gap-1 overflow-x-auto px-3 py-2">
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
          <Outlet />
        </main>
      </div>
    </div>
  );
}
