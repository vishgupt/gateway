import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ConfigsPage } from '../src/pages/ConfigsPage';
import { mockFetch, jsonBody } from './mockApi';

describe('ConfigsPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('lists configs and creates a config with parsed JSON', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/configs' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return { status: 201, body: { data: { id: 'cfg-2' } } };
      }
      if (url === '/v1/admin/configs') {
        return {
          body: {
            data: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-1',
                slug: 'pc-main',
                name: 'Main',
                current_version_id: 'v1',
                current_version_no: 1,
                config: {},
                is_default: true,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });

    render(<ConfigsPage />);
    expect(await screen.findByText('pc-main')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /new config/i }));
    fireEvent.change(screen.getByLabelText('Slug'), {
      target: { value: 'new-cfg' },
    });
    fireEvent.change(screen.getByLabelText('Config JSON'), {
      target: { value: '{"provider":"openai"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({
      slug: 'new-cfg',
      config: { provider: 'openai' },
    });
  });
});
