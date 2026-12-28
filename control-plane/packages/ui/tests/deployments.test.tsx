import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DeploymentsPage } from '../src/pages/DeploymentsPage';

const deploy = vi.fn().mockResolvedValue(undefined);
const forceFail = vi.fn().mockResolvedValue(undefined);
const deployCtx: any = {
  status: {
    active: {
      id: 'd1',
      version: 2,
      status: 'created',
      isActive: true,
      draftRevision: 4,
      note: 'first',
      error: null,
      createdAt: new Date().toISOString(),
      activatedAt: new Date().toISOString(),
    },
    draftRevision: 5,
    pendingChanges: true,
  },
  deployments: [
    {
      id: 'd1',
      version: 2,
      status: 'created',
      isActive: true,
      draftRevision: 4,
      note: 'first',
      error: null,
      createdAt: new Date().toISOString(),
      activatedAt: new Date().toISOString(),
    },
  ],
  loading: false,
  deploying: false,
  error: null,
  refresh: vi.fn(),
  deploy,
  forceFail,
};

vi.mock('../src/lib/deploy', () => ({
  useDeploy: () => deployCtx,
}));

describe('DeploymentsPage', () => {
  beforeEach(() => {
    deploy.mockClear();
    forceFail.mockClear();
  });

  it('shows deployment status and deploys current draft', async () => {
    render(<DeploymentsPage />);
    expect(screen.getByText('Live v2')).toBeInTheDocument();
    expect(screen.getByText('Draft changes pending')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Deployment note (optional)'), {
      target: { value: 'ship it' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: /deploy current draft/i })
    );
    await waitFor(() => expect(deploy).toHaveBeenCalledWith('ship it'));
  });

  it('offers force-fail action for pending deployments', async () => {
    deployCtx.deployments = [
      ...deployCtx.deployments,
      {
        id: 'd2',
        version: 3,
        status: 'pending',
        isActive: false,
        draftRevision: 5,
        note: 'stuck',
        error: null,
        createdAt: new Date().toISOString(),
        activatedAt: null,
      },
    ];
    render(<DeploymentsPage />);
    fireEvent.click(screen.getByRole('button', { name: /force fail/i }));
    await waitFor(() => expect(forceFail).toHaveBeenCalledWith('d2'));
    deployCtx.deployments = deployCtx.deployments.filter(
      (d: any) => d.id !== 'd2'
    );
  });
});
