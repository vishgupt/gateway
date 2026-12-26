import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EnforcementsPage } from '../src/pages/EnforcementsPage';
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
