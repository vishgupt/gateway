import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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

  it('shows inherited defaults and saves workspace overrides', async () => {
    const workspacePuts: any[] = [];
    mockFetch((url, init) => {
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
    render(
      <MemoryRouter>
        <GatewaySettingsPage />
      </MemoryRouter>
    );
    expect(
      await screen.findByText('Inherited from organization')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Edit organization defaults →')
    ).toBeInTheDocument();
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
