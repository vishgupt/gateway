import { Hono } from 'hono';
import { recursiveAfterRequestHookHandler } from '../../../../src/handlers/handlerUtils';
import { retryRequest } from '../../../../src/handlers/retryHandler';
import {
  afterRequestHookHandler,
  responseHandler,
} from '../../../../src/handlers/responseHandlers';
import { createAuditState } from '../../../../src/middlewares/audit/context';
import { registerUsageRecorder } from '../../../../src/middlewares/audit/usageAccounting';

jest.mock('../../../../src/handlers/retryHandler', () => ({
  retryRequest: jest.fn(),
}));

jest.mock('../../../../src/handlers/responseHandlers', () => ({
  responseHandler: jest.fn(),
  afterRequestHookHandler: jest.fn(),
}));

const mockRetryRequest = retryRequest as jest.Mock;
const mockResponseHandler = responseHandler as jest.Mock;
const mockAfterRequestHookHandler = afterRequestHookHandler as jest.Mock;

interface Attempt {
  mappedStatus?: number;
  responseJson?: any;
  originalResponseJson?: any;
  afterStatus?: number;
  mappedHeaders?: Record<string, string>;
}

function makeLogObject() {
  const logObject: any = {};
  logObject.updateRequestContext = jest.fn(() => logObject);
  logObject.addResponse = jest.fn(() => logObject);
  logObject.addExecutionTime = jest.fn(() => logObject);
  logObject.log = jest.fn();
  return logObject;
}

function makeRequestContext(c: any, retryConfig: any) {
  return {
    honoContext: c,
    providerOption: { provider: 'openai' },
    isStreaming: false,
    params: {},
    endpoint: 'chatComplete',
    strictOpenAiCompliance: true,
    requestTimeout: 1000,
    retryConfig,
    requestURL: 'http://provider.test/v1/chat/completions',
  };
}

async function runScenario(opts: { attempts: Attempt[]; retryConfig?: any }) {
  const attempts = opts.attempts;
  let retryIndex = 0;
  let responseIndex = 0;
  let hookIndex = 0;

  mockRetryRequest.mockImplementation(async () => {
    const attempt = attempts[retryIndex];
    const index = retryIndex++;
    return {
      response: new Response('provider', {
        status: attempt.mappedStatus ?? 200,
      }),
      attempt: index,
      createdAt: new Date(),
      skip: false,
    };
  });

  mockResponseHandler.mockImplementation(async () => {
    const attempt = attempts[responseIndex++];
    return {
      response: new Response('mapped', {
        status: attempt.mappedStatus ?? 200,
        headers: attempt.mappedHeaders ?? {
          'content-type': 'application/json',
        },
      }),
      responseJson: attempt.responseJson ?? null,
      originalResponseJson: attempt.originalResponseJson ?? null,
    };
  });

  mockAfterRequestHookHandler.mockImplementation(
    async (_c: any, mappedResponse: Response) => {
      const attempt = attempts[hookIndex++];
      if (attempt.afterStatus === undefined) return mappedResponse;
      return new Response(mappedResponse.body, {
        status: attempt.afterStatus,
        headers: mappedResponse.headers,
      });
    }
  );

  const seen: Array<{
    promptTokens: number;
    completionTokens: number;
    cost: number;
  }> = [];
  let auditState: any;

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
    (c as any).set('policyUsageMeta', {
      provider: 'openai',
      model: 'gpt-4o',
    });
    auditState = createAuditState(c, () => 1000);
    registerUsageRecorder(c, async (usage, cost) => {
      if (usage) {
        seen.push({
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          cost,
        });
      }
    });
    await next();
  });
  app.get('/test', async (c) => {
    const providerContext: any = {
      getRequestHandler: jest.fn(() => 'handler'),
    };
    const hooksService: any = { areSyncHooksAvailable: false };
    const result = await recursiveAfterRequestHookHandler(
      makeRequestContext(
        c,
        opts.retryConfig ?? {
          attempts: 0,
          onStatusCodes: [],
          useRetryAfterHeader: false,
        }
      ) as any,
      { headers: {} },
      0,
      'span-1',
      providerContext,
      hooksService,
      makeLogObject()
    );
    return result.mappedResponse;
  });
  const res = await app.request('/test');
  return { seen, state: auditState, res };
}

describe('recursiveAfterRequestHookHandler usage observation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('records usage only from the final successful retry attempt', async () => {
    const { seen, state, res } = await runScenario({
      attempts: [
        {
          mappedStatus: 429,
          responseJson: { error: { message: 'rate limited' } },
        },
        {
          mappedStatus: 200,
          responseJson: {
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          },
        },
      ],
      retryConfig: {
        attempts: 1,
        onStatusCodes: [429],
        useRetryAfterHeader: false,
      },
    });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].promptTokens).toBe(10);
    expect(seen[0].completionTokens).toBe(5);
    expect(seen[0].cost).toBeCloseTo((10 * 2 + 5 * 10) / 1e6);
    expect(state.usageRecorded).toBe(true);
    expect(state.usageAvailable).toBe(true);
    expect(state.promptTokens).toBe(10);
    expect(state.completionTokens).toBe(5);
  });

  it('does not record usage for an error-status final response', async () => {
    const { seen, state, res } = await runScenario({
      attempts: [
        {
          mappedStatus: 429,
          responseJson: {
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          },
        },
      ],
    });
    expect(res.status).toBe(429);
    expect(seen).toHaveLength(0);
    expect(state.usageRecorded).toBe(false);
    expect(state.usageAvailable).toBe(false);
  });

  it.each([246, 446])(
    'does not record usage when hooks fail with status %i',
    async (afterStatus) => {
      const { seen, state, res } = await runScenario({
        attempts: [
          {
            mappedStatus: 200,
            afterStatus,
            responseJson: {
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            },
          },
        ],
      });
      expect(res.status).toBe(afterStatus);
      expect(seen).toHaveLength(0);
      expect(state.usageRecorded).toBe(false);
    }
  );

  it('does not record usage for cache-hit responses', async () => {
    const { seen, state, res } = await runScenario({
      attempts: [
        {
          mappedStatus: 200,
          mappedHeaders: {
            'content-type': 'application/json',
            'x-portkey-cache-status': 'HIT',
          },
          responseJson: {
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          },
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(0);
    expect(state.usageRecorded).toBe(false);
  });

  it('records usage for a successful non-cached response', async () => {
    const { seen, state, res } = await runScenario({
      attempts: [
        {
          mappedStatus: 200,
          responseJson: {
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          },
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(state.usageAvailable).toBe(true);
    expect(state.promptTokens).toBe(10);
    expect(state.completionTokens).toBe(5);
  });
});
