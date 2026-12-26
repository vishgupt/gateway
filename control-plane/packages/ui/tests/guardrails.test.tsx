import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GuardrailsPage } from '../src/pages/GuardrailsPage';
import { mockFetch, jsonBody } from './mockApi';

describe('GuardrailsPage', () => {
  beforeEach(() => localStorage.clear());

  it('lists guardrails and creates one with parsed checks/actions', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/guardrails' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              id: 'g2',
              workspace_id: 'ws-1',
              slug: 'no-secrets',
              name: 'No secrets',
              description: null,
              checks: [],
              actions: { deny: true },
              status: 'active',
            },
          },
        };
      }
      if (url === '/v1/admin/guardrails') {
        return {
          body: {
            data: [
              {
                id: 'g1',
                workspace_id: 'ws-1',
                slug: 'existing',
                name: 'Existing',
                description: null,
                checks: [{ id: 'default.contains', parameters: {} }],
                actions: { deny: true, async: false },
                status: 'active',
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });

    render(<GuardrailsPage />);
    expect(await screen.findByText('Existing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /new guardrail/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'No secrets' },
    });
    fireEvent.change(screen.getByLabelText('Slug'), {
      target: { value: 'no-secrets' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({
      name: 'No secrets',
      slug: 'no-secrets',
      actions: { deny: true, async: false },
    });
    expect(Array.isArray(posts[0].checks)).toBe(true);
  });
});
