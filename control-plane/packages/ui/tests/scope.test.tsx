import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const switchWorkspace = vi.fn().mockResolvedValue(undefined);
const authValue: any = {
  token: 'tok',
  auth: { orgId: 'o1', workspaceId: 'w1', role: 'org_admin' },
  organization: { id: 'o1', name: 'Org One' },
  workspace: { id: 'w1', name: 'WS One' },
  organizations: [
    { id: 'o1', name: 'Org One', createdAt: '', workspaceCount: 1 },
    { id: 'o2', name: 'Org Two', createdAt: '', workspaceCount: 1 },
  ],
  workspaces: [
    {
      id: 'w1',
      organizationId: 'o1',
      organizationName: 'Org One',
      name: 'WS One',
      createdAt: '',
    },
    {
      id: 'w2',
      organizationId: 'o2',
      organizationName: 'Org Two',
      name: 'WS Two',
      createdAt: '',
    },
  ],
  loading: false,
  login: vi.fn(),
  logout: vi.fn(),
  refreshContext: vi.fn(),
  switchWorkspace,
};

vi.mock('../src/lib/auth', () => ({
  useAuth: () => authValue,
  useOptionalAuth: () => authValue,
  AuthProvider: ({ children }: any) => children,
}));

vi.mock('../src/lib/deploy', () => ({
  useOptionalDeploy: () => ({
    status: {
      active: null,
      draftRevision: 1,
      pendingChanges: true,
    },
    deployments: [],
    loading: false,
    deploying: false,
    error: null,
    refresh: vi.fn(),
    deploy: vi.fn(),
  }),
  useDeploy: () => ({}),
  DeployProvider: ({ children }: any) => children,
}));

import { ScopeProvider } from '../src/lib/scope';
import { Layout } from '../src/components/Layout';

function Location() {
  const loc = useLocation();
  return <div data-testid="path">{loc.pathname}</div>;
}

function renderApp(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <ScopeProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/global/overview" element={<div>Global Home</div>} />
            <Route path="/org/overview" element={<div>Org Home</div>} />
            <Route path="/workspace/overview" element={<div>WS Home</div>} />
            <Route path="/org/workspaces" element={<div>Org Workspaces</div>} />
          </Route>
        </Routes>
        <Location />
      </ScopeProvider>
    </MemoryRouter>
  );
}

describe('scope views', () => {
  beforeEach(() => {
    localStorage.clear();
    switchWorkspace.mockClear();
  });

  it('global view hides org/workspace selectors and deploy controls', () => {
    renderApp('/global/overview');
    expect(screen.getByText('Global view')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Organization' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Workspace' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^deploy$/i })).toBeNull();
  });

  it('switches to organization view and shows only org selector', async () => {
    renderApp('/global/overview');
    fireEvent.click(screen.getAllByRole('button', { name: 'Organization' })[0]);
    expect(await screen.findByText('Org Home')).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Organization' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Workspace' })).toBeNull();
    expect(screen.getByTestId('path').textContent).toBe('/org/overview');
  });

  it('switches to workspace view and shows deploy controls', async () => {
    renderApp('/org/overview');
    fireEvent.click(screen.getAllByRole('button', { name: 'Workspace' })[0]);
    expect(await screen.findByText('WS Home')).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Organization' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Workspace' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^deploy$/i })
    ).toBeInTheDocument();
    expect(screen.getByTestId('path').textContent).toBe('/workspace/overview');
  });
});
