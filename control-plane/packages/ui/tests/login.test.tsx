import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { LoginPage } from '../src/pages/LoginPage';
import { getToken } from '../src/lib/api';
import { mockFetch } from './mockApi';

function renderLogin() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/workspace/overview"
            element={<div>Overview Screen</div>}
          />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('LoginPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('logs in, stores token and redirects to overview', async () => {
    mockFetch((url) => {
      if (url === '/v1/admin/auth/login') {
        return {
          body: {
            data: {
              token: 'jwt-1',
              auth: { orgId: 'o', workspaceId: 'ws-1', role: 'org_admin' },
            },
          },
        };
      }
      if (url === '/v1/admin/me') {
        return {
          body: {
            auth: { orgId: 'o', workspaceId: 'ws-1', role: 'org_admin' },
          },
        };
      }
      if (url === '/v1/admin/organizations') return { body: { data: [] } };
      if (url === '/v1/admin/workspaces') return { body: { data: [] } };
      throw new Error(`unexpected ${url}`);
    });
    renderLogin();
    fireEvent.change(screen.getByLabelText('Console password'), {
      target: { value: 'secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Overview Screen')).toBeInTheDocument();
    expect(getToken()).toBe('jwt-1');
  });

  it('shows an error for invalid credentials', async () => {
    mockFetch((url) => {
      if (url === '/v1/admin/auth/login') {
        return { status: 401, body: { error: 'invalid_credentials' } };
      }
      return { body: {} };
    });
    renderLogin();
    fireEvent.change(screen.getByLabelText('Console password'), {
      target: { value: 'wrong' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
    expect(getToken()).toBeNull();
  });
});
