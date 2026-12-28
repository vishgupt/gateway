import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OrgGatewayDefaultsPage } from '../src/pages/OrgGatewayDefaultsPage';
import { mockFetch, jsonBody } from './mockApi';

vi.mock('../src/lib/scope', () => ({
  useScope: () => ({
    selectedOrgId: 'o1',
    selectedOrganization: { id: 'o1', name: 'Acme', workspaceCount: 2 },
  }),
  useOptionalScope: () => null,
}));

const orgContext = {
  defaults: {
    debug_log: true,
    debug_log_sample_rate: 0.25,
    request_timeout_ms: 5000,
  },
  workspaceCount: 2,
  overrideCount: 1,
};

describe('OrgGatewayDefaultsPage', () => {
  beforeEach(() => localStorage.clear());

  it('loads and saves organization defaults with impact summary', async () => {
    const puts: any[] = [];
    mockFetch((url, init) => {
      if (
        url === '/v1/admin/organizations/o1/gateway-settings' &&
        init?.method === 'PUT'
      ) {
        puts.push(jsonBody(init));
        return { body: { data: orgContext } };
      }
      if (url === '/v1/admin/organizations/o1/gateway-settings') {
        return { body: { data: orgContext } };
      }
      return { body: { data: {} } };
    });
    render(
      <MemoryRouter>
        <OrgGatewayDefaultsPage />
      </MemoryRouter>
    );
    const timeoutInput = (await screen.findByLabelText(
      'Request timeout cap (ms)'
    )) as HTMLInputElement;
    await waitFor(() => expect(timeoutInput.value).toBe('5000'));
    const sampleInput = (await screen.findByLabelText(
      'Debug log sample rate'
    )) as HTMLInputElement;
    await waitFor(() => expect(sampleInput.value).toBe('0.25'));
    fireEvent.change(sampleInput, { target: { value: '0.5' } });
    expect(screen.getByText('With overrides')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Gateway lockout'));
    fireEvent.click(
      screen.getByRole('button', { name: /save organization defaults/i })
    );
    await waitFor(() => expect(puts.length).toBe(1));
    expect(puts[0]).toEqual({
      gateway_lockout: true,
      debug_log: true,
      debug_log_sample_rate: 0.5,
      request_timeout_ms: 5000,
    });
  });

  it('rejects debug log sample rate outside 0..1', async () => {
    const puts: any[] = [];
    mockFetch((url, init) => {
      if (
        url === '/v1/admin/organizations/o1/gateway-settings' &&
        init?.method === 'PUT'
      ) {
        puts.push(jsonBody(init));
        return { body: { data: orgContext } };
      }
      if (url === '/v1/admin/organizations/o1/gateway-settings') {
        return { body: { data: orgContext } };
      }
      return { body: { data: {} } };
    });
    render(
      <MemoryRouter>
        <OrgGatewayDefaultsPage />
      </MemoryRouter>
    );
    const sampleInput = (await screen.findByLabelText(
      'Debug log sample rate'
    )) as HTMLInputElement;
    await waitFor(() => expect(sampleInput.value).toBe('0.25'));
    fireEvent.change(sampleInput, { target: { value: '1.5' } });
    fireEvent.click(
      screen.getByRole('button', { name: /save organization defaults/i })
    );
    expect(
      await screen.findByText('Debug log sample rate must be between 0 and 1')
    ).toBeInTheDocument();
    expect(puts.length).toBe(0);
  });
});
