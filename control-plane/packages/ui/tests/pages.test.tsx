import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GatewaySettingsPage } from '../src/pages/GatewaySettingsPage';
import { mockFetch, jsonBody } from './mockApi';

const context = {
  defaults: {
    gateway_lockout: false,
    debug_log: true,
    debug_log_sample_rate: 0.2,
    request_timeout_ms: 5000,
  },
  workspace: { gateway_lockout: true },
  effective: {
    gateway_lockout: true,
    debug_log: true,
    debug_log_sample_rate: 0.2,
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
    const wsSample = screen.getByLabelText('Workspace debug log sample rate');
    fireEvent.change(wsSample, { target: { value: '0.3' } });
    fireEvent.click(screen.getByRole('button', { name: /save overrides/i }));
    await waitFor(() => expect(workspacePuts.length).toBe(1));
    expect(workspacePuts[0]).toEqual({
      gateway_lockout: false,
      debug_log_sample_rate: 0.3,
      cache_ttl_ms: 1000,
    });
  });

  it('shows effective and inherited debug log sample rate', async () => {
    mockFetch((url) => {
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
    expect(screen.getAllByText('0.2')).toHaveLength(2);
  });

  it('rejects a workspace debug log sample rate outside 0..1', async () => {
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
    const wsSample = screen.getByLabelText('Workspace debug log sample rate');
    fireEvent.change(wsSample, { target: { value: '-0.1' } });
    fireEvent.click(screen.getByRole('button', { name: /save overrides/i }));
    expect(
      await screen.findByText('Debug log sample rate must be between 0 and 1')
    ).toBeInTheDocument();
    expect(workspacePuts.length).toBe(0);
  });

  it('shows effective default sample rate 1 when debug is enabled without an explicit rate', async () => {
    const noRateContext = {
      defaults: { debug_log: true, gateway_lockout: false },
      workspace: { debug_log: true },
      effective: { debug_log: true, gateway_lockout: false },
    };
    mockFetch((url) => {
      if (url === '/v1/admin/gateway-settings') {
        return { body: { data: noRateContext } };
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
    expect(screen.getAllByText('1 (default)').length).toBeGreaterThan(0);
  });

  it('requires a sample rate value when the workspace override is checked', async () => {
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
    fireEvent.click(screen.getByLabelText('Debug log sample rate override'));
    fireEvent.click(screen.getByRole('button', { name: /save overrides/i }));
    expect(
      await screen.findByText(
        'Debug log sample rate is required when override is enabled'
      )
    ).toBeInTheDocument();
    expect(workspacePuts.length).toBe(0);
  });
});
