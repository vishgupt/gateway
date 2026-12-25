import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OrganizationsPage } from '../src/pages/OrganizationsPage';
import { WorkspacesPage } from '../src/pages/WorkspacesPage';
import { mockFetch, jsonBody } from './mockApi';

vi.mock('../src/lib/auth', () => ({
  useOptionalAuth: () => null,
  useAuth: () => {
    throw new Error('not used');
  },
}));

describe('OrganizationsPage', () => {
  beforeEach(() => localStorage.clear());

  it('creates and lists organizations', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/organizations' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              organization: {
                id: 'o1',
                name: 'Acme',
                createdAt: new Date().toISOString(),
                workspaceCount: 1,
              },
              workspace: {
                id: 'w1',
                organizationId: 'o1',
                organizationName: 'Acme',
                name: 'Prod',
                createdAt: new Date().toISOString(),
              },
            },
          },
        };
      }
      if (url === '/v1/admin/organizations') {
        return {
          body: {
            data: [
              {
                id: 'o0',
                name: 'Existing',
                createdAt: new Date().toISOString(),
                workspaceCount: 0,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });
    render(<OrganizationsPage />);
    expect(await screen.findByText('Existing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /new organization/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Acme' },
    });
    fireEvent.change(
      screen.getByLabelText('Initial workspace name (optional)'),
      {
        target: { value: 'Prod' },
      }
    );
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toEqual({
      name: 'Acme',
      initialWorkspaceName: 'Prod',
    });
  });
});

describe('WorkspacesPage', () => {
  beforeEach(() => localStorage.clear());

  it('lists workspaces and creates one', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/workspaces' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              id: 'w2',
              organizationId: 'o1',
              organizationName: 'Acme',
              name: 'Staging',
              createdAt: new Date().toISOString(),
            },
          },
        };
      }
      if (url === '/v1/admin/workspaces') {
        return {
          body: {
            data: [
              {
                id: 'w1',
                organizationId: 'o1',
                organizationName: 'Acme',
                name: 'Prod',
                createdAt: new Date().toISOString(),
              },
            ],
          },
        };
      }
      if (url === '/v1/admin/organizations') {
        return {
          body: {
            data: [
              {
                id: 'o1',
                name: 'Acme',
                createdAt: new Date().toISOString(),
                workspaceCount: 1,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });
    render(<WorkspacesPage />);
    expect(await screen.findByText('Prod')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /new workspace/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Staging' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toEqual({ orgId: 'o1', name: 'Staging' });
  });
});
