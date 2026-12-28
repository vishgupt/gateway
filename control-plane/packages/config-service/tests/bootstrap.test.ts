import { resolveBootstrap } from '../src/bootstrap';
import { createHash } from 'crypto';
import {
  signedTestDeployment,
  testBundle,
} from '../../../../tests/helpers/signing';

const hash = (k: string) => createHash('sha256').update(k).digest('hex');

function deploymentRow(deployment: any) {
  return {
    manifest: deployment.manifest,
    bundle: deployment.bundle,
    manifest_key_id: deployment.signature.keyId,
    manifest_signature: deployment.signature.value,
  };
}

describe('resolveBootstrap', () => {
  it('returns the signed deployment bundle from the active deployment', async () => {
    const bundle = testBundle({
      workspaceId: 'ws-1',
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk-1' } },
      },
      keys: {
        'key-1': {
          keyId: 'key-1',
          keyHash: 'hash-1',
          status: 'active',
          scopes: [],
          defaultRoutingConfigId: 'cfg-1',
          expiresAt: null,
          policies: { rules: [] },
        },
      },
    });
    const deployment = signedTestDeployment('ws-1', 2, bundle);

    const query = async (sql: string, params?: any[]) => {
      if (sql.includes('FROM active_api_keys')) {
        expect(params?.[0]).toBe(hash('pk_test'));
        return {
          rows: [
            {
              workspace_id: 'ws-1',
              version: 2,
              key_id: 'key-1',
              status: 'active',
              expires_at: null,
            },
          ],
        };
      }
      if (sql.includes('FROM workspace_deployments')) {
        return { rows: [deploymentRow(deployment)] };
      }
      return { rows: [] };
    };

    const out = await resolveBootstrap({ query }, { apiKey: 'pk_test' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.data.workspaceId).toBe('ws-1');
      expect(out.data.version).toBe(2);
      expect(out.data.keyId).toBe('key-1');
      expect(out.data.deployment).toEqual(deployment);
      expect(
        out.data.deployment.bundle.routingConfigs['cfg-1'].config.apiKey
      ).toBe('sk-1');
      expect(out.data.deployment.bundle.keys['key-1'].status).toBe('active');
    }
  });

  it('rejects unknown api key', async () => {
    const out = await resolveBootstrap(
      { query: async () => ({ rows: [] }) },
      { apiKey: 'pk_bad' }
    );
    expect(out.status).toBe(401);
  });

  it('returns prices from routing-config bootstrap', async () => {
    const bundle = testBundle({
      workspaceId: 'ws-1',
      routingConfigs: { 'cfg-1': { config: {} } },
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 1,
          outputCostPerMillion: 2,
        },
      ],
    });
    const deployment = signedTestDeployment('ws-1', 3, bundle);
    const query = async (sql: string) => {
      if (sql.includes('FROM active_routing_configs')) {
        return { rows: [{ workspace_id: 'ws-1', version: 3 }] };
      }
      if (sql.includes('FROM workspace_deployments')) {
        return { rows: [deploymentRow(deployment)] };
      }
      return { rows: [] };
    };
    const out = await resolveBootstrap({ query }, { routingConfigId: 'cfg-1' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.data.deployment.bundle.prices[0].model).toBe('gpt-4o');
    }
  });
});
