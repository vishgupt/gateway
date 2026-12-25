import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button } from './ui';

const navItems = [
  { to: '/overview', label: 'Overview' },
  { to: '/providers', label: 'Providers' },
  { to: '/configs', label: 'Configs' },
  { to: '/api-keys', label: 'API Keys' },
  { to: '/policies', label: 'Policies' },
  { to: '/model-prices', label: 'Model Prices' },
  { to: '/enforcements', label: 'Enforcements' },
  { to: '/rollback', label: 'Rollback' },
];

export function Layout() {
  const { auth, logout } = useAuth();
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
          <div className="ml-auto flex items-center gap-3 text-xs text-gray-600">
            {auth && (
              <span>
                {auth.workspaceId} · {auth.role}
              </span>
            )}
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
