import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GatewaySettingsPage } from '../src/pages/GatewaySettingsPage';
import { mockFetch, jsonBody } from './mockApi';

const context = {
  defaults: {
    gateway_lockout: false,
    debug_log: true,
    request_timeout_ms: 5000,
  },
  workspace: { gateway_lockout: true },
  effective: {
    gateway_lockout: true,
    debug_log: true,
    request_timeout_ms: 5000,
  },
};

describe('GatewaySettingsPage', () => {
  beforeEach(() => localStorage.clear());

  it('loads and saves organization defaults and workspace overrides', async () => {
    const defaultPuts: any[] = [];
    const workspacePuts: any[] = [];
    mockFetch((url, init) => {
      if (
        url === '/v1/admin/gateway-settings/defaults' &&
        init?.method === 'PUT'
      ) {
        defaultPuts.push(jsonBody(init));
        return { body: { data: context } };
      }
      if (
        url === '/v1/admin/gateway-settings/workspace' &&
        init?.method === 'PUT'
      ) {
        workspacePuts.push(jsonBody(init));
        return { body: { data: context } };
      }
      if (url === '/v1/admin/gateway-settings') {
        return { body: { data: context } };
      }
      return { body: { data: {} } };
    });
    render(<GatewaySettingsPage />);
    const timeoutInput = (await screen.findByLabelText(
      'Request timeout cap (ms)'
    )) as HTMLInputElement;
    await waitFor(() => expect(timeoutInput.value).toBe('5000'));
    fireEvent.click(screen.getByLabelText('Gateway lockout'));
    fireEvent.click(screen.getByRole('button', { name: /save defaults/i }));
    await waitFor(() => expect(defaultPuts.length).toBe(1));
    expect(defaultPuts[0]).toEqual({
      gateway_lockout: true,
      debug_log: true,
      request_timeout_ms: 5000,
    });

    fireEvent.change(screen.getByLabelText('Gateway lockout override'), {
      target: { value: 'disabled' },
    });
    fireEvent.click(screen.getByLabelText('Override cache TTL cap'));
    fireEvent.change(screen.getByLabelText('Workspace cache TTL cap (ms)'), {
      target: { value: '1000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save overrides/i }));
    await waitFor(() => expect(workspacePuts.length).toBe(1));
    expect(workspacePuts[0]).toEqual({
      gateway_lockout: false,
      cache_ttl_ms: 1000,
    });
  });
});
