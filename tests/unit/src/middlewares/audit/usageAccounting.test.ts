import { Hono } from 'hono';
import {
  recordObservedUsage,
  registerUsageRecorder,
  computeUsageCost,
} from '../../../../../src/middlewares/audit/usageAccounting';
import { createAuditState } from '../../../../../src/middlewares/audit/context';

describe('usageAccounting', () => {
  it('computes cost from policy prices once', () => {
    const pc = {
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 2,
          outputCostPerMillion: 10,
        },
      ],
    } as any;
    expect(
      computeUsageCost(pc, 'openai', 'gpt-4o', {
        promptTokens: 10,
        completionTokens: 5,
      })
    ).toBeCloseTo((10 * 2 + 5 * 10) / 1e6);
  });

  it('updates audit state and invokes registered recorders', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      (c as any).set('policyContext', {
        workspaceId: 'ws',
        prices: [
          {
            provider: 'openai',
            model: 'gpt-4o',
            inputCostPerMillion: 2,
            outputCostPerMillion: 10,
          },
        ],
      });
      createAuditState(c, () => 1000);
      const seen: Array<{ prompt: number; completion: number; cost: number }> =
        [];
      registerUsageRecorder(c, async (usage, cost) => {
        if (usage)
          seen.push({
            prompt: usage.promptTokens,
            completion: usage.completionTokens,
            cost,
          });
      });
      await next();
      await recordObservedUsage(
        c,
        { promptTokens: 10, completionTokens: 5 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      expect(seen).toHaveLength(1);
      expect(seen[0].prompt).toBe(10);
      expect(seen[0].completion).toBe(5);
      expect(seen[0].cost).toBeCloseTo((10 * 2 + 5 * 10) / 1e6);
    });
    app.get('/v1/test', (c) => c.text('ok'));
    const res = await app.request('/v1/test');
    expect(res.status).toBe(200);
  });
});
