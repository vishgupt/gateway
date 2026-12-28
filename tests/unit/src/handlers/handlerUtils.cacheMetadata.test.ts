import { Hono } from 'hono';
import { tryPost } from '../../../../src/handlers/handlerUtils';
import { retryRequest } from '../../../../src/handlers/retryHandler';
import { responseHandler } from '../../../../src/handlers/responseHandlers';

jest.mock('../../../../src/handlers/retryHandler', () => ({
  retryRequest: jest.fn(),
}));

jest.mock('../../../../src/handlers/responseHandlers', () => {
  const actual = jest.requireActual(
    '../../../../src/handlers/responseHandlers'
  );
  return {
    ...actual,
    responseHandler: jest.fn(),
  };
});

jest.mock('../../../../src/handlers/services/providerContext', () => ({
  ProviderContext: jest.fn().mockImplementation(() => ({
    getFullURL: jest
      .fn()
      .mockResolvedValue('https://provider.test/v1/chat/completions'),
    hasRequestHandler: jest.fn().mockReturnValue(true),
    getHeaders: jest.fn().mockResolvedValue({}),
    getRequestHandler: jest.fn(() => jest.fn()),
  })),
}));

const mockRetryRequest = retryRequest as jest.Mock;
const mockResponseHandler = responseHandler as jest.Mock;

function makeHooksManager(opts: {
  shouldDeny?: boolean;
  transformed?: any;
  afterResults?: any[];
}) {
  const hooksResult = {
    beforeRequestHooksResult: [],
    afterRequestHooksResult: opts.afterResults ?? [],
  };
  const span: any = {
    id: 'span-1',
    getContext: () => ({
      request: { isTransformed: false, json: null },
      response: opts.transformed
        ? { isTransformed: true, json: opts.transformed }
        : { isTransformed: false },
    }),
    getHooksResult: () => hooksResult,
  };
  return {
    createSpan: jest.fn(() => span),
    getSpan: jest.fn(() => span),
    getHooksToExecute: jest.fn(() => []),
    executeHooks: jest.fn(async (_id: string, hookTypes: string[]) => {
      if (hookTypes.includes('syncAfterRequestHook')) {
        return { shouldDeny: Boolean(opts.shouldDeny) };
      }
      return { shouldDeny: false };
    }),
    setSpanContextResponse: jest.fn(),
  };
}

async function runTryPost(opts: { preHookJson: any; hooksManager: any }) {
  mockRetryRequest.mockResolvedValue({
    response: new Response('provider', { status: 200 }),
    attempt: 0,
    createdAt: new Date(),
    skip: false,
  });
  mockResponseHandler.mockResolvedValue({
    response: new Response(JSON.stringify(opts.preHookJson), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
    responseJson: opts.preHookJson,
    originalResponseJson: opts.preHookJson,
  });

  const app = new Hono();
  let capturedMeta: any;
  let responseStatus = 0;

  app.post('/test', async (c) => {
    (c as any).set('hooksManager', opts.hooksManager);
    const response = await tryPost(
      c,
      { provider: 'openai', cache: { mode: 'simple' } },
      { model: 'gpt-4o', messages: [] },
      { 'content-type': 'application/json' },
      'chatComplete',
      0
    );
    capturedMeta = (c as any).get('cacheWriteMeta');
    responseStatus = response.status;
    return response;
  });

  const res = await app.request('/test', { method: 'POST' });
  return {
    status: responseStatus,
    responseJson: await res.json(),
    meta: capturedMeta,
  };
}

describe('tryPost cacheWriteMeta final response body', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('stores the post-afterRequestHook transformed response body', async () => {
    const preHookJson = {
      choices: [{ message: { content: 'pre-hook' } }],
    };
    const transformed = {
      choices: [{ message: { content: 'post-hook' } }],
    };
    const afterResults = [{ id: 'hook-1', verdict: true }];
    const hooksManager = makeHooksManager({
      transformed,
      afterResults,
    });

    const { status, responseJson, meta } = await runTryPost({
      preHookJson,
      hooksManager,
    });

    expect(status).toBe(200);
    expect(meta?.responseJson).toEqual({
      ...transformed,
      hook_results: {
        before_request_hooks: [],
        after_request_hooks: afterResults,
      },
    });
    expect(meta?.responseJson.choices[0].message.content).toBe('post-hook');
    expect(responseJson).toEqual(meta?.responseJson);
  });

  it('stores the post-hook denial body when an after-request hook denies', async () => {
    const preHookJson = {
      choices: [{ message: { content: 'pre-hook' } }],
    };
    const afterResults = [{ id: 'deny-hook', verdict: false }];
    const hooksManager = makeHooksManager({
      shouldDeny: true,
      afterResults,
    });

    const { status, responseJson, meta } = await runTryPost({
      preHookJson,
      hooksManager,
    });

    expect(status).toBe(446);
    expect(meta?.responseJson).toEqual({
      error: {
        message:
          'The guardrail checks defined in the config failed. You can find more information in the `hook_results` object.',
        type: 'hooks_failed',
        param: null,
        code: null,
      },
      hook_results: {
        before_request_hooks: [],
        after_request_hooks: afterResults,
      },
    });
    expect(meta?.responseJson.choices).toBeUndefined();
    expect(responseJson).toEqual(meta?.responseJson);
  });
});
