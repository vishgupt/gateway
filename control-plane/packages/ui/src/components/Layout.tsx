import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button, Select } from './ui';

const navItems = [
  { to: '/overview', label: 'Overview' },
  { to: '/organizations', label: 'Organizations' },
  { to: '/workspaces', label: 'Workspaces' },
  { to: '/providers', label: 'Providers' },
  { to: '/configs', label: 'Configs' },
  { to: '/api-keys', label: 'API Keys' },
  { to: '/policies', label: 'Policies' },
  { to: '/model-prices', label: 'Model Prices' },
  { to: '/enforcements', label: 'Enforcements' },
  { to: '/rollback', label: 'Rollback' },
];

export function Layout() {
  const {
    auth,
    organization,
    organizations,
    workspaces,
    switchWorkspace,
    logout,
  } = useAuth();
  const [switching, setSwitching] = useState(false);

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
    <div className="flex min-h-screen bg-gray-50 text-gray-900">
      <aside className="hidden w-56 shrink-0 border-r border-gray-200 bg-white p-4 md:block">
        <div className="mb-6 text-sm font-semibold">Gateway Control Plane</div>
        <nav className="space-y-1">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `block rounded-md px-3 py-2 text-sm ${
                  isActive
                    ? 'bg-gray-900 text-white'
                    : 'text-gray-700 hover:bg-gray-100'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-gray-200 bg-white px-4 py-3">
          <nav className="flex gap-2 overflow-x-auto text-xs md:hidden">
            {navItems.map((item) => (
              <NavLink key={item.to} to={item.to} className="whitespace-nowrap">
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-gray-600">
            <Select
              aria-label="Organization"
              className="w-40"
              value={activeOrgId}
              onChange={(e) => onOrgChange(e.target.value)}
            >
              {organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Workspace"
              className="w-48"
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
            {auth && <span>{auth.role}</span>}
            <Button variant="outline" onClick={logout}>
              Logout
            </Button>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
