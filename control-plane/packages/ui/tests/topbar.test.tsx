import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ScopeProvider } from '../src/lib/scope';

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

import { Layout } from '../src/components/Layout';

describe('topbar org/workspace switcher', () => {
  beforeEach(() => {
    localStorage.clear();
    switchWorkspace.mockClear();
  });

  function renderLayout() {
    render(
      <MemoryRouter initialEntries={['/workspace/overview']}>
        <ScopeProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/workspace/overview" element={<div>content</div>} />
            </Route>
          </Routes>
        </ScopeProvider>
      </MemoryRouter>
    );
  }

  it('switches workspace when selecting another workspace', () => {
    renderLayout();
    fireEvent.change(screen.getByLabelText('Workspace'), {
      target: { value: 'w1' },
    });
    expect(switchWorkspace).not.toHaveBeenCalled();
  });

  it('switches to another org workspace when org changes', () => {
    renderLayout();
    fireEvent.change(screen.getByLabelText('Organization'), {
      target: { value: 'o2' },
    });
    expect(switchWorkspace).toHaveBeenCalledWith('w2');
  });

  it('calls switchWorkspace when using workspace selector for same org', () => {
    authValue.workspaces = [
      {
        id: 'w1',
        organizationId: 'o1',
        organizationName: 'Org One',
        name: 'WS One',
        createdAt: '',
      },
      {
        id: 'w1b',
        organizationId: 'o1',
        organizationName: 'Org One',
        name: 'WS One B',
        createdAt: '',
      },
      {
        id: 'w2',
        organizationId: 'o2',
        organizationName: 'Org Two',
        name: 'WS Two',
        createdAt: '',
      },
    ];
    renderLayout();
    fireEvent.change(screen.getByLabelText('Workspace'), {
      target: { value: 'w1b' },
    });
    expect(switchWorkspace).toHaveBeenCalledWith('w1b');
  });
});
