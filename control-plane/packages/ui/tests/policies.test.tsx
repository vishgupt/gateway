import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PoliciesPage } from '../src/pages/PoliciesPage';
import { mockFetch, jsonBody } from './mockApi';

describe('PoliciesPage', () => {
  beforeEach(() => localStorage.clear());

  it('lists flat policies and creates a key-scoped limit', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/policies' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              id: 'p2',
              workspace_id: 'ws-1',
              name: 'Per-key RPM',
              kind: 'rate_limit',
              metric: 'requests',
              window: 'minute',
              limit_amount: 60,
              conditions: [{ key: 'api_key', value: ['k1'] }],
              status: 'active',
            },
          },
        };
      }
      if (url === '/v1/admin/policies') {
        return {
          body: {
            data: [
              {
                id: 'p1',
                workspace_id: 'ws-1',
                name: 'Workspace RPM',
                kind: 'rate_limit',
                metric: 'requests',
                window: 'minute',
                limit_amount: 600,
                conditions: [],
                status: 'active',
              },
            ],
          },
        };
      }
      if (url === '/v1/admin/api-keys') {
        return {
          body: {
            data: [
              {
                id: 'k1',
                workspace_id: 'ws-1',
                name: 'prod-key',
                key_prefix: 'pk_prod',
                scopes: [],
                default_routing_config_id: null,
                status: 'active',
                expires_at: null,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });

    render(<PoliciesPage />);
    expect(await screen.findByText('Workspace RPM')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /new policy/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Per-key RPM' },
    });
    fireEvent.change(screen.getByLabelText('Limit'), {
      target: { value: '60' },
    });
    fireEvent.change(screen.getByLabelText('Applies to'), {
      target: { value: 'selected_keys' },
    });
    fireEvent.click(screen.getByLabelText('prod-key'));
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toEqual({
      name: 'Per-key RPM',
      kind: 'rate_limit',
      metric: 'requests',
      window: 'minute',
      limit_amount: 60,
      conditions: [{ key: 'api_key', value: ['k1'] }],
      status: 'active',
    });
  });
});
