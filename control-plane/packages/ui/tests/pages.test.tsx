import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EnforcementsPage } from '../src/pages/EnforcementsPage';
import { RollbackPage } from '../src/pages/RollbackPage';
import { mockFetch, jsonBody } from './mockApi';

describe('EnforcementsPage', () => {
  beforeEach(() => localStorage.clear());

  it('loads and saves enforcements', async () => {
    const puts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/enforcements' && init?.method === 'PUT') {
        puts.push(jsonBody(init));
        return { body: { data: puts[0] } };
      }
      if (url === '/v1/admin/enforcements') {
        return {
          body: {
            data: {
              gateway_lockout: false,
              debug_log: true,
              request_timeout_ms: 5000,
            },
          },
        };
      }
      return { body: { data: {} } };
    });
    render(<EnforcementsPage />);
    const timeoutInput = (await screen.findByLabelText(
      'Request timeout cap (ms)'
    )) as HTMLInputElement;
    await waitFor(() => expect(timeoutInput.value).toBe('5000'));
    fireEvent.click(screen.getByLabelText('Gateway lockout'));
    fireEvent.click(screen.getByRole('button', { name: /save enforcements/i }));
    await waitFor(() => expect(puts.length).toBe(1));
    expect(puts[0]).toEqual({
      gateway_lockout: true,
      debug_log: true,
      request_timeout_ms: 5000,
    });
  });
});

describe('RollbackPage', () => {
  it('rolls back to a selected release', async () => {
    let rollbackBody: any = null;
    mockFetch((url, init) => {
      if (url === '/v1/admin/rollback' && init?.method === 'POST') {
        rollbackBody = jsonBody(init);
        return { body: { data: { release: 3, manifest: {} } } };
      }
      if (url === '/v1/admin/releases') {
        return {
          body: {
            data: [
              {
                release: 2,
                createdAt: new Date().toISOString(),
                routingConfigCount: 1,
                keyCount: 1,
                hasEnforcements: false,
                hasPrices: false,
              },
              {
                release: 1,
                createdAt: new Date().toISOString(),
                routingConfigCount: 1,
                keyCount: 1,
                hasEnforcements: false,
                hasPrices: false,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });
    render(<RollbackPage />);
    await screen.findByText(/#2/);
    const buttons = screen.getAllByRole('button', { name: /^rollback$/i });
    fireEvent.click(buttons[1]);
    fireEvent.click(screen.getByRole('button', { name: /confirm rollback/i }));
    await waitFor(() => expect(rollbackBody).toEqual({ release: 1 }));
  });
});
