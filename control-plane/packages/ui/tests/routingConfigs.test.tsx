import { describe, it, expect, beforeEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { RoutingConfigsPage } from '../src/pages/RoutingConfigsPage';
import { mockFetch, jsonBody } from './mockApi';

describe('RoutingConfigsPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('lists routing configs and creates one with parsed JSON', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/routing-configs' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return { status: 201, body: { data: { id: 'cfg-2' } } };
      }
      if (url === '/v1/admin/routing-configs') {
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

    render(<RoutingConfigsPage />);
    expect(await screen.findByText('pc-main')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /new routing config/i })
    );
    fireEvent.change(screen.getByLabelText('Slug'), {
      target: { value: 'new-cfg' },
    });
    fireEvent.change(screen.getByLabelText('Routing config JSON'), {
      target: { value: '{"provider":"openai"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({
      slug: 'new-cfg',
      config: { provider: 'openai' },
    });
  });

  it('activates a selected version from the versions modal', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const listItem = {
      id: 'cfg-1',
      workspace_id: 'ws-1',
      slug: 'pc-main',
      name: 'Main',
      current_version_id: 'v2',
      current_version_no: 2,
      config: {},
      is_default: true,
    };
    mockFetch((url, init) => {
      calls.push({ url, method: init?.method });
      if (url === '/v1/admin/routing-configs/cfg-1/versions') {
        return {
          body: {
            data: [
              {
                id: 'v2',
                routing_config_id: 'cfg-1',
                version_no: 2,
                config: {},
                published_at: new Date().toISOString(),
              },
              {
                id: 'v1',
                routing_config_id: 'cfg-1',
                version_no: 1,
                config: { provider: '@openai-prod' },
                published_at: new Date().toISOString(),
              },
            ],
          },
        };
      }
      if (
        url === '/v1/admin/routing-configs/cfg-1/versions/v1/activate' &&
        init?.method === 'POST'
      ) {
        return {
          body: {
            data: {
              ...listItem,
              current_version_id: 'v1',
              current_version_no: 1,
            },
          },
        };
      }
      if (url === '/v1/admin/routing-configs') {
        return { body: { data: [listItem] } };
      }
      return { body: { data: [] } };
    });

    render(<RoutingConfigsPage />);
    expect(await screen.findByText('pc-main')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^versions$/i }));
    const useButton = await screen.findByRole('button', {
      name: /use this version/i,
    });
    fireEvent.click(useButton);
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: '/v1/admin/routing-configs/cfg-1/versions/v1/activate',
        method: 'POST',
      })
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId('version-v1')).getByText('active')
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId('version-v1')).queryByRole('button', {
        name: /use this version/i,
      })
    ).toBeNull();
  });
});
