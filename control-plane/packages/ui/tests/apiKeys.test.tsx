import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ApiKeysPage } from '../src/pages/ApiKeysPage';
import { mockFetch, jsonBody } from './mockApi';

describe('ApiKeysPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('creates an API key and reveals the plaintext once', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/api-keys' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              id: 'key-1',
              workspace_id: 'ws-1',
              name: 'app',
              key_prefix: 'pk_secret',
              scopes: [],
              default_routing_config_id: null,
              status: 'active',
              expires_at: null,
              key: 'pk_secret_123',
            },
          },
        };
      }
      if (url === '/v1/admin/api-keys') return { body: { data: [] } };
      if (url === '/v1/admin/routing-configs') return { body: { data: [] } };
      return { body: { data: [] } };
    });

    render(<ApiKeysPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: /new api key/i })
    );
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'app' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('pk_secret_123')).toBeInTheDocument();
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0].name).toBe('app');
  });
});
