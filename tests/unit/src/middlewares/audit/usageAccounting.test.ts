import { Hono } from 'hono';
import {
  recordObservedUsage,
  registerUsageRecorder,
  computeUsageCost,
} from '../../../../../src/middlewares/audit/usageAccounting';
import {
  createAuditState,
  getAuditContext,
} from '../../../../../src/middlewares/audit/context';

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

  it('does not latch on null usage and records later usage once', async () => {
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
        if (usage) {
          seen.push({
            prompt: usage.promptTokens,
            completion: usage.completionTokens,
            cost,
          });
        }
      });
      await next();
      await recordObservedUsage(c, null, {
        provider: 'openai',
        model: 'gpt-4o',
      });
      await recordObservedUsage(
        c,
        { promptTokens: 10, completionTokens: 5 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      await recordObservedUsage(
        c,
        { promptTokens: 99, completionTokens: 99 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      expect(seen).toHaveLength(1);
      expect(seen[0].prompt).toBe(10);
      expect(seen[0].completion).toBe(5);
      expect(seen[0].cost).toBeCloseTo((10 * 2 + 5 * 10) / 1e6);
      const state = getAuditContext(c);
      expect(state?.usageRecorded).toBe(true);
      expect(state?.usageAvailable).toBe(true);
      expect(state?.promptTokens).toBe(10);
      expect(state?.completionTokens).toBe(5);
    });
    app.get('/v1/test', (c) => c.text('ok'));
    const res = await app.request('/v1/test');
    expect(res.status).toBe(200);
  });

  it('dedupes observed usage without an audit context', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      const seen: Array<{ prompt: number; completion: number }> = [];
      registerUsageRecorder(c, async (usage) => {
        if (usage) {
          seen.push({
            prompt: usage.promptTokens,
            completion: usage.completionTokens,
          });
        }
      });
      await next();
      await recordObservedUsage(c, {
        promptTokens: 1,
        completionTokens: 2,
      });
      await recordObservedUsage(c, {
        promptTokens: 3,
        completionTokens: 4,
      });
      expect(seen).toEqual([{ prompt: 1, completion: 2 }]);
    });
    app.get('/v1/test', (c) => c.text('ok'));
    const res = await app.request('/v1/test');
    expect(res.status).toBe(200);
  });
});
