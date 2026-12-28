import { Context } from 'hono';
import {
  AZURE_OPEN_AI,
  BEDROCK,
  WORKERS_AI,
  HEADER_KEYS,
  POWERED_BY,
  GOOGLE_VERTEX_AI,
  OPEN_AI,
  AZURE_AI_INFERENCE,
  ANTHROPIC,
  CONTENT_TYPES,
  HUGGING_FACE,
  STABILITY_AI,
  SAGEMAKER,
  FIREWORKS_AI,
  CORTEX,
  ORACLE,
} from '../globals';
import { endpointStrings } from '../providers/types';
import { Options, Params, StrategyModes, Targets } from '../types/requestBody';
import { convertKeysToCamelCase } from '../utils';
import { retryRequest } from './retryHandler';
import { env } from 'hono/adapter';
import { afterRequestHookHandler, responseHandler } from './responseHandlers';
import { HookSpan } from '../middlewares/hooks';
import { ConditionalRouter } from '../services/conditionalRouter';
import { RouterError } from '../errors/RouterError';
import { GatewayError } from '../errors/GatewayError';
import { HookType } from '../middlewares/hooks/types';
import { extractUsageFromJson } from '../middlewares/policyEnforcer/usage';
import { recordObservedUsage } from '../middlewares/audit/usageAccounting';
import {
  markAuditProviderMeta,
  markAuditResponseMeta,
} from '../middlewares/audit/context';
import {
  captureAuditDebug,
  captureAuditDebugError,
} from '../middlewares/audit/debugCapture';

// Services
import { CacheResponseObject, CacheService } from './services/cacheService';
import { HooksService } from './services/hooksService';
import { PreRequestValidatorService } from './services/preRequestValidatorService';
import { ProviderContext } from './services/providerContext';
import { RequestContext } from './services/requestContext';
import { ResponseService } from './services/responseService';

function constructRequestBody(
  requestContext: RequestContext,
  providerHeaders: Record<string, string>
): BodyInit | null {
  const headerContentType = providerHeaders[HEADER_KEYS.CONTENT_TYPE];
  const requestContentType = requestContext.getHeader(HEADER_KEYS.CONTENT_TYPE);

  let body: BodyInit | null = null;

  const isMultiPartRequest =
    headerContentType === CONTENT_TYPES.MULTIPART_FORM_DATA ||
    (requestContext.endpoint == 'proxy' &&
      requestContentType === CONTENT_TYPES.MULTIPART_FORM_DATA);

  const isProxyAudio =
    requestContext.endpoint == 'proxy' &&
    requestContentType?.startsWith(CONTENT_TYPES.GENERIC_AUDIO_PATTERN);

  const reqBody = requestContext.transformedRequestBody;

  if (isMultiPartRequest) {
    body = reqBody as FormData;
  } else if (requestContext.requestBody instanceof ReadableStream) {
    body = requestContext.requestBody;
  } else if (isProxyAudio) {
    body = reqBody as ArrayBuffer;
  } else if (requestContentType) {
    body = JSON.stringify(reqBody);
  }

  if (['GET', 'DELETE'].includes(requestContext.method)) {
    body = null;
  }

  return body;
}

function constructRequestHeaders(
  requestContext: RequestContext,
  providerConfigMappedHeaders: any
): Record<string, string> {
  const {
    method,
    forwardHeaders,
    requestHeaders,
    endpoint: fn,
    honoContext: c,
  } = requestContext;

  const proxyHeaders: Record<string, string> = {};
  // Handle proxy headers
  if (fn === 'proxy') {
    const poweredByHeadersPattern = `x-${POWERED_BY}-`;
    const headersToAvoidForCloudflare = ['expect'];
    const headersToIgnore = [
      ...(env(c).CUSTOM_HEADERS_TO_IGNORE ?? []),
      ...headersToAvoidForCloudflare,
    ];
    headersToIgnore.push('content-length');
    Object.keys(requestHeaders).forEach((key: string) => {
      if (
        !headersToIgnore.includes(key) &&
        !key.startsWith(poweredByHeadersPattern)
      ) {
        proxyHeaders[key] = requestHeaders[key];
      }
    });
    // Remove brotli from accept-encoding because cloudflare has problems with it
    // if (proxyHeaders['accept-encoding']?.includes('br'))
    //   proxyHeaders['accept-encoding'] = proxyHeaders[
    //     'accept-encoding'
    //   ]?.replace('br', '');
  }
  const baseHeaders: any = {
    'content-type': 'application/json',
  };

  let headers: Record<string, string> = {};

  Object.keys(providerConfigMappedHeaders).forEach((h: string) => {
    headers[h.toLowerCase()] = providerConfigMappedHeaders[h];
  });

  const forwardHeadersMap: Record<string, string> = {};

  forwardHeaders.forEach((h: string) => {
    const lowerCaseHeaderKey = h.toLowerCase();
    if (requestHeaders[lowerCaseHeaderKey])
      forwardHeadersMap[lowerCaseHeaderKey] =
        requestHeaders[lowerCaseHeaderKey];
  });

  // Add any headers that the model might need
  headers = {
    ...baseHeaders,
    ...headers,
    ...forwardHeadersMap,
    ...(fn === 'proxy' && proxyHeaders),
  };

  const contentType = headers['content-type']?.split(';')[0];
  const isGetMethod = method === 'GET';
  const isMultipartFormData = contentType === CONTENT_TYPES.MULTIPART_FORM_DATA;
  const shouldDeleteContentTypeHeader =
    (isGetMethod || isMultipartFormData) && headers;

  if (shouldDeleteContentTypeHeader) {
    delete headers['content-type'];
    if (fn === 'uploadFile') {
      headers['Content-Type'] = requestHeaders['content-type'];
      if (requestHeaders[`x-${POWERED_BY}-file-purpose`]) {
        headers[`x-${POWERED_BY}-file-purpose`] =
          requestHeaders[`x-${POWERED_BY}-file-purpose`];
      }
    }
  }

  return headers;
}

/**
 * Constructs the request options for the API call.
 *
 * @param {any} headers - The headers to add in the request.
 * @param {string} provider - The provider for the request.
 * @param {string} method - The HTTP method for the request.
 * @returns {RequestInit} - The fetch options for the request.
 */
export async function constructRequest(
  providerContext: ProviderContext,
  requestContext: RequestContext
): Promise<RequestInit> {
  const providerMappedHeaders =
    await providerContext.getHeaders(requestContext);

  const headers = constructRequestHeaders(
    requestContext,
    providerMappedHeaders
  );

  const fetchOptions: RequestInit = {
    method: requestContext.method,
    headers,
    ...(requestContext.endpoint === 'uploadFile' && { duplex: 'half' }),
  };

  const body = constructRequestBody(requestContext, providerMappedHeaders);
  if (body) {
    fetchOptions.body = body;
  }

  return fetchOptions;
}

/**
 * Selects a provider based on their assigned weights.
 * The weight is used to determine the probability of each provider being chosen.
 * If all providers have a weight of 0, an error will be thrown.
 *
 * @param {Options[]} providers - The available providers.
 * @returns {Options} - The selected provider.
 * @throws Will throw an error if no provider is selected, or if all weights are 0.
 */
export function selectProviderByWeight(providers: Options[]): Options {
  // Assign a default weight of 1 to providers with undefined weight
  providers = providers.map((provider) => ({
    ...provider,
    weight: provider.weight ?? 1,
  }));

  // Compute the total weight
  const totalWeight = providers.reduce(
    (sum: number, provider: any) => sum + provider.weight,
    0
  );

  // Select a random weight between 0 and totalWeight
  let randomWeight = Math.random() * totalWeight;

  // Find the provider that corresponds to the selected weight
  for (const [index, provider] of providers.entries()) {
    // @ts-ignore since weight is being default set above
    if (randomWeight < provider.weight) {
      return { ...provider, index };
    }
    // @ts-ignore since weight is being default set above
    randomWeight -= provider.weight;
  }

  throw new Error('No provider selected, please check the weights');
}

export function convertHooksShorthand(
  hooksArr: any,
  type: string,
  hookType: HookType
) {
  return hooksArr.map((hook: any) => {
    let hooksObject: any = {
      type: hookType,
      id: `${type}_guardrail_${Math.random().toString(36).substring(2, 5)}`,
    };

    // if the deny key is present (true or false), add it to hooksObject and remove it from guardrails
    [
      'deny',
      'on_fail',
      'on_success',
      'async',
      'id',
      'type',
      'guardrail_version_id',
      'sequential',
    ].forEach((key) => {
      if (hook.hasOwnProperty(key)) {
        hooksObject[key] = hook[key];
        delete hook[key];
      }
    });

    hooksObject = convertKeysToCamelCase(hooksObject);

    // Now, add all the checks to the checks array
    hooksObject.checks = Object.keys(hook).map((key) => {
      const id = hook[key].id ?? key;
      return {
        id: id.includes('.') ? id : `default.${id}`,
        parameters: hook[key],
        is_enabled: hook[key].is_enabled,
      };
    });

    return hooksObject;
  });
}

/**
 * Makes a POST request to a provider and returns the response.
 * The POST request is constructed using the provider, apiKey, and requestBody parameters.
 * The fn parameter is the type of request being made (e.g., "complete", "chatComplete").
 *
 * @param {Options} providerOption - The provider options. This object follows the Options interface and may contain a RetrySettings object for retry configuration.
 * @param {RequestBody} requestBody - The request body.
 * @param {string} fn - The function for the request.
 * @returns {Promise<CompletionResponse>} - The response from the POST request.
 * @throws Will throw an error if the response is not ok or if all retry attempts fail.
 */
export async function tryPost(
  c: Context,
  providerOption: Options,
  requestBody: Params | FormData | ArrayBuffer | ReadableStream,
  requestHeaders: Record<string, string>,
  fn: endpointStrings,
  currentIndex: number | string,
  method: string = 'POST'
): Promise<Response> {
  const requestContext = new RequestContext(
    c,
    providerOption,
    fn,
    requestHeaders,
    requestBody,
    method,
    currentIndex as number
  );
  const overrideModel = (providerOption.overrideParams as any)?.model;
  const bodyModel =
    typeof (requestBody as any)?.model === 'string'
      ? (requestBody as any).model
      : undefined;
  c.set('policyUsageMeta', {
    provider: providerOption.provider,
    model: overrideModel ?? bodyModel,
  });
  markAuditProviderMeta(
    c,
    providerOption.provider,
    overrideModel ?? bodyModel ?? null
  );
  markAuditResponseMeta(c, {
    stream: requestContext.isStreaming,
  });
  captureAuditDebug(c, {
    request_headers: requestHeaders,
    request_body: requestBody,
  });
  const hooksService = new HooksService(requestContext);
  const providerContext = new ProviderContext(requestContext.provider);
  const responseService = new ResponseService(requestContext, hooksService);
  const hookSpan: HookSpan = hooksService.hookSpan;

  // Set the requestURL in requestContext
  requestContext.requestURL = await providerContext.getFullURL(requestContext);

  // before_request_hooks handler
  const {
    response: brhResponse,
    createdAt: brhCreatedAt,
    transformedBody,
  } = await beforeRequestHookHandler(c, hookSpan.id);
  if (brhResponse) {
    // transformedRequestBody is required to be set in the request context.
    // So in case the before request hooks fail (with deny as true), we need to set it here.
    // If the hooks do not result in a 446 response, transformedRequestBody is determined on the updated HookSpan context.
    if (!providerContext.hasRequestHandler(requestContext)) {
      requestContext.transformToProviderRequestAndSave();
    }

    const { response } = await responseService.create({
      response: brhResponse,
      responseTransformer: undefined,
      isResponseAlreadyMapped: false,
      cache: {
        isCacheHit: false,
        cacheStatus: undefined,
        cacheKey: undefined,
      },
      retryAttempt: 0,
      createdAt: brhCreatedAt,
    });

    markAuditResponseMeta(c, {
      retryCount: 0,
      statusCode: response.status,
    });

    return response;
  }

  // If before request hook transformed the body, update the request context
  if (transformedBody) {
    requestContext.params = hookSpan.getContext().request.json;
  }
  captureAuditDebug(c, {
    transformed_request: transformedBody ?? requestContext.params,
  });

  // Attach the body of the request
  if (!providerContext.hasRequestHandler(requestContext)) {
    requestContext.transformToProviderRequestAndSave();
  }

  // Construct the base object for the request
  const fetchOptions: RequestInit = await constructRequest(
    providerContext,
    requestContext
  );
  captureAuditDebug(c, {
    provider_request_headers: fetchOptions.headers as Record<string, string>,
    provider_request_body: requestContext.transformedRequestBody,
  });

  // Cache Handler
  const cacheService = new CacheService(c, hooksService);
  const cacheResponseObject: CacheResponseObject =
    await cacheService.getCachedResponse(
      requestContext,
      fetchOptions.headers || {}
    );
  if (cacheResponseObject.cacheResponse) {
    const { response } = await responseService.create({
      response: cacheResponseObject.cacheResponse,
      responseTransformer: requestContext.endpoint,
      cache: {
        isCacheHit: true,
        cacheStatus: cacheResponseObject.cacheStatus,
        cacheKey: cacheResponseObject.cacheKey,
      },
      isResponseAlreadyMapped: false,
      retryAttempt: 0,
      fetchOptions,
      createdAt: cacheResponseObject.createdAt,
      executionTime: 0,
    });

    markAuditResponseMeta(c, {
      retryCount: 0,
      cacheStatus: cacheResponseObject.cacheStatus,
      statusCode: response.status,
    });

    return response;
  }

  // Prerequest validator (For virtual key budgets)
  const preRequestValidatorService = new PreRequestValidatorService(
    c,
    requestContext
  );
  const { response: preRequestValidatorResponse, modelPricingConfig } =
    await preRequestValidatorService.getResponse();

  if (modelPricingConfig) {
    requestContext.updateModelPricingConfig(modelPricingConfig);
  }
  if (preRequestValidatorResponse) {
    const { response } = await responseService.create({
      response: preRequestValidatorResponse,
      responseTransformer: undefined,
      isResponseAlreadyMapped: false,
      cache: {
        isCacheHit: false,
        cacheStatus: cacheResponseObject.cacheStatus,
        cacheKey: cacheResponseObject.cacheKey,
      },
      retryAttempt: 0,
      fetchOptions,
      createdAt: new Date(),
    });

    markAuditResponseMeta(c, {
      retryCount: 0,
      cacheStatus: cacheResponseObject.cacheStatus,
      statusCode: response.status,
    });

    return response;
  }

  // Request Handler (Including retries, recursion and hooks)
  const {
    mappedResponse,
    mappedResponseJson,
    retryCount,
    createdAt,
    originalResponseJson,
  } = await recursiveAfterRequestHookHandler(
    requestContext,
    fetchOptions,
    0,
    hookSpan.id,
    providerContext,
    hooksService
  );

  const { response } = await responseService.create({
    response: mappedResponse,
    responseTransformer: undefined,
    isResponseAlreadyMapped: true,
    cache: {
      isCacheHit: false,
      cacheStatus: cacheResponseObject.cacheStatus,
      cacheKey: cacheResponseObject.cacheKey,
    },
    retryAttempt: retryCount,
    fetchOptions,
    createdAt,
    originalResponseJson,
  });

  markAuditResponseMeta(c, {
    retryCount: retryCount ?? 0,
    cacheStatus: cacheResponseObject.cacheStatus,
    statusCode: response.status,
  });

  const cacheableResponse =
    response.status >= 200 &&
    response.status < 300 &&
    response.status !== 246 &&
    response.headers.get('x-portkey-cache-status') !== 'HIT';
  if (!requestContext.isStreaming && cacheableResponse) {
    c.set('cacheWriteMeta', {
      requestParams: requestContext.params,
      transformedBody: requestContext.transformedRequestBody,
      providerUrl:
        (requestContext.providerOption as any)?.rubeusURL ??
        requestContext.requestURL,
      cacheMode: requestContext.cacheConfig.mode,
      cacheMaxAge: requestContext.cacheConfig.maxAge,
      responseJson: mappedResponseJson,
    });
  }

  return response;
}

export async function tryTargetsRecursively(
  c: Context,
  targetGroup: Targets,
  request: Params | FormData | ReadableStream,
  requestHeaders: Record<string, string>,
  fn: endpointStrings,
  method: string,
  jsonPath: string,
  inheritedConfig: Record<string, any> = {}
): Promise<Response> {
  const currentTarget: any = { ...targetGroup };
  let currentJsonPath = jsonPath;
  const strategyMode = currentTarget.strategy?.mode;

  // start: merge inherited config with current target config (preference given to current)
  const currentInheritedConfig: Record<string, any> = {
    id: inheritedConfig.id || currentTarget.id,
    overrideParams: {
      ...inheritedConfig.overrideParams,
      ...currentTarget.overrideParams,
    },
    retry: currentTarget.retry
      ? { ...currentTarget.retry }
      : { ...inheritedConfig.retry },
    cache: currentTarget.cache
      ? { ...currentTarget.cache }
      : { ...inheritedConfig.cache },
    requestTimeout: null,
    defaultInputGuardrails: inheritedConfig.defaultInputGuardrails,
    defaultOutputGuardrails: inheritedConfig.defaultOutputGuardrails,
  };

  // Inherited config can be empty only for the base case of recursive call.
  // To avoid redundant conversion of guardrails to hooks, we do this check.
  if (Object.keys(inheritedConfig).length === 0) {
    if (currentTarget.defaultInputGuardrails) {
      currentInheritedConfig.defaultInputGuardrails = [
        ...convertHooksShorthand(
          currentTarget.defaultInputGuardrails,
          'input',
          HookType.GUARDRAIL
        ),
      ];
    }
    if (currentTarget.defaultOutputGuardrails) {
      currentInheritedConfig.defaultOutputGuardrails = [
        ...convertHooksShorthand(
          currentTarget.defaultOutputGuardrails,
          'output',
          HookType.GUARDRAIL
        ),
      ];
    }
  }

  if (typeof currentTarget.strictOpenAiCompliance === 'boolean') {
    currentInheritedConfig.strictOpenAiCompliance =
      currentTarget.strictOpenAiCompliance;
  } else if (typeof inheritedConfig.strictOpenAiCompliance === 'boolean') {
    currentInheritedConfig.strictOpenAiCompliance =
      inheritedConfig.strictOpenAiCompliance;
  }

  if (currentTarget.forwardHeaders) {
    currentInheritedConfig.forwardHeaders = [...currentTarget.forwardHeaders];
  } else if (inheritedConfig.forwardHeaders) {
    currentInheritedConfig.forwardHeaders = [...inheritedConfig.forwardHeaders];
    currentTarget.forwardHeaders = [...inheritedConfig.forwardHeaders];
  }

  if (currentTarget.customHost) {
    currentInheritedConfig.customHost = currentTarget.customHost;
  } else if (inheritedConfig.customHost) {
    currentInheritedConfig.customHost = inheritedConfig.customHost;
    currentTarget.customHost = inheritedConfig.customHost;
  }

  if (currentTarget.requestTimeout) {
    currentInheritedConfig.requestTimeout = currentTarget.requestTimeout;
  } else if (inheritedConfig.requestTimeout) {
    currentInheritedConfig.requestTimeout = inheritedConfig.requestTimeout;
    currentTarget.requestTimeout = inheritedConfig.requestTimeout;
  }

  if (currentTarget.inputGuardrails) {
    currentTarget.beforeRequestHooks = [
      ...(currentTarget.beforeRequestHooks || []),
      ...convertHooksShorthand(
        currentTarget.inputGuardrails,
        'input',
        HookType.GUARDRAIL
      ),
    ];
  }

  if (currentTarget.outputGuardrails) {
    currentTarget.afterRequestHooks = [
      ...(currentTarget.afterRequestHooks || []),
      ...convertHooksShorthand(
        currentTarget.outputGuardrails,
        'output',
        HookType.GUARDRAIL
      ),
    ];
  }

  if (currentTarget.inputMutators) {
    currentTarget.beforeRequestHooks = [
      ...(currentTarget.beforeRequestHooks || []),
      ...convertHooksShorthand(
        currentTarget.inputMutators,
        'input',
        HookType.MUTATOR
      ),
    ];
  }

  if (currentTarget.outputMutators) {
    currentTarget.afterRequestHooks = [
      ...(currentTarget.afterRequestHooks || []),
      ...convertHooksShorthand(
        currentTarget.outputMutators,
        'output',
        HookType.MUTATOR
      ),
    ];
  }

  if (currentTarget.afterRequestHooks) {
    currentInheritedConfig.afterRequestHooks = [
      ...currentTarget.afterRequestHooks,
    ];
  } else if (inheritedConfig.afterRequestHooks) {
    currentInheritedConfig.afterRequestHooks = [
      ...inheritedConfig.afterRequestHooks,
    ];
    currentTarget.afterRequestHooks = [...inheritedConfig.afterRequestHooks];
  }

  if (currentTarget.beforeRequestHooks) {
    currentInheritedConfig.beforeRequestHooks = [
      ...currentTarget.beforeRequestHooks,
    ];
  } else if (inheritedConfig.beforeRequestHooks) {
    currentInheritedConfig.beforeRequestHooks = [
      ...inheritedConfig.beforeRequestHooks,
    ];
    currentTarget.beforeRequestHooks = [...inheritedConfig.beforeRequestHooks];
  }

  currentTarget.overrideParams = {
    ...currentInheritedConfig.overrideParams,
  };

  currentTarget.retry = {
    ...currentInheritedConfig.retry,
  };

  currentTarget.cache = {
    ...currentInheritedConfig.cache,
  };

  currentTarget.defaultInputGuardrails = [
    ...currentInheritedConfig.defaultInputGuardrails,
  ];
  currentTarget.defaultOutputGuardrails = [
    ...currentInheritedConfig.defaultOutputGuardrails,
  ];
  // end: merge inherited config with current target config (preference given to current)

  const isHandlingCircuitBreaker = currentInheritedConfig.id;
  if (isHandlingCircuitBreaker) {
    const healthyTargets = (currentTarget.targets || [])
      .map((t: any, index: number) => ({
        ...t,
        originalIndex: index,
      }))
      .filter((t: any) => !t.isOpen);

    if (healthyTargets.length) {
      currentTarget.targets = healthyTargets;
    }
  }

  let response;

  switch (strategyMode) {
    case StrategyModes.FALLBACK:
      for (const [index, target] of currentTarget.targets.entries()) {
        const originalIndex = target.originalIndex || index;
        response = await tryTargetsRecursively(
          c,
          target,
          request,
          requestHeaders,
          fn,
          method,
          `${currentJsonPath}.targets[${originalIndex}]`,
          currentInheritedConfig
        );
        const codes = currentTarget.strategy?.onStatusCodes;
        const gatewayException =
          response?.headers.get('x-portkey-gateway-exception') === 'true';
        if (
          // If onStatusCodes is provided, and the response status is not in the list
          (Array.isArray(codes) && !codes.includes(response?.status)) ||
          // If onStatusCodes is not provided, and the response is ok
          (!codes && response?.ok) ||
          // If the response is a gateway exception
          gatewayException
        ) {
          // Skip the fallback
          break;
        }
      }
      break;

    case StrategyModes.LOADBALANCE:
      currentTarget.targets.forEach((t: Options) => {
        if (t.weight === undefined) {
          t.weight = 1;
        }
      });
      let totalWeight = currentTarget.targets.reduce(
        (sum: number, provider: any) => sum + provider.weight,
        0
      );

      let randomWeight = Math.random() * totalWeight;
      for (const [index, provider] of currentTarget.targets.entries()) {
        const originalIndex = provider.originalIndex || index;
        if (randomWeight < provider.weight) {
          currentJsonPath = currentJsonPath + `.targets[${originalIndex}]`;
          response = await tryTargetsRecursively(
            c,
            provider,
            request,
            requestHeaders,
            fn,
            method,
            currentJsonPath,
            currentInheritedConfig
          );
          break;
        }
        randomWeight -= provider.weight;
      }
      break;

    case StrategyModes.CONDITIONAL: {
      let metadata: Record<string, string>;
      try {
        metadata = JSON.parse(requestHeaders[HEADER_KEYS.METADATA]);
      } catch (err) {
        metadata = {};
      }

      let params =
        request instanceof FormData ||
        request instanceof ReadableStream ||
        request instanceof ArrayBuffer
          ? {} // Send empty object if not JSON
          : request;

      let conditionalRouter: ConditionalRouter;
      let finalTarget: Targets;
      try {
        conditionalRouter = new ConditionalRouter(currentTarget, {
          metadata,
          params,
          url: { pathname: c.req.path },
        });
        finalTarget = conditionalRouter.resolveTarget();
      } catch (conditionalRouter: any) {
        throw new RouterError(conditionalRouter.message);
      }

      const originalIndex = finalTarget.originalIndex || finalTarget.index;
      response = await tryTargetsRecursively(
        c,
        finalTarget,
        request,
        requestHeaders,
        fn,
        method,
        `${currentJsonPath}.targets[${originalIndex}]`,
        currentInheritedConfig
      );
      break;
    }

    case StrategyModes.SINGLE:
      const originalIndex = currentTarget.targets[0].originalIndex || 0;
      response = await tryTargetsRecursively(
        c,
        currentTarget.targets[0],
        request,
        requestHeaders,
        fn,
        method,
        `${currentJsonPath}.targets[${originalIndex}]`,
        currentInheritedConfig
      );
      break;

    default:
      try {
        response = await tryPost(
          c,
          currentTarget,
          request,
          requestHeaders,
          fn,
          currentJsonPath,
          method
        );
        if (isHandlingCircuitBreaker) {
          await c.get('handleCircuitBreakerResponse')?.(
            response,
            currentInheritedConfig.id,
            currentTarget.cbConfig,
            currentJsonPath,
            c
          );
        }
      } catch (error: any) {
        // tryPost always returns a Response.
        // TypeError will check for all unhandled exceptions.
        // GatewayError will check for all handled exceptions which cannot allow the request to proceed.
        console.error(
          'tryTargetsRecursively error: ',
          error.message,
          error.cause,
          error.stack
        );
        captureAuditDebugError(c, error);
        const errorMessage =
          error instanceof GatewayError
            ? error.message
            : 'Something went wrong';
        response = new Response(
          JSON.stringify({
            status: 'failure',
            message: errorMessage,
          }),
          {
            status: error instanceof GatewayError ? error.status : 500,
            headers: {
              'content-type': 'application/json',
              // Add this header so that the fallback loop can be interrupted if its an exception.
              'x-portkey-gateway-exception': 'true',
            },
          }
        );
      }
      break;
  }

  return response!;
}

export function getRequestConfig(c: Context): Options | Targets {
  const resolved = c.get('resolvedConfig' as any) as
    | Options
    | Targets
    | undefined;
  if (!resolved || typeof resolved !== 'object') {
    throw new GatewayError('config_unavailable', 503);
  }
  return resolved;
}

export async function recursiveAfterRequestHookHandler(
  requestContext: RequestContext,
  options: any,
  retryAttemptsMade: any,
  hookSpanId: string,
  providerContext: ProviderContext,
  hooksService: HooksService
): Promise<{
  mappedResponse: Response;
  mappedResponseJson: Record<string, any> | null;
  retryCount: number;
  createdAt: Date;
  originalResponseJson?: Record<string, any> | null;
}> {
  const {
    honoContext: c,
    providerOption,
    isStreaming: isStreamingMode,
    params: gatewayParams,
    endpoint: fn,
    strictOpenAiCompliance,
    requestTimeout,
    retryConfig: retry,
  } = requestContext;

  let response, retryCount, createdAt, retrySkipped;

  const requestHandler = providerContext.getRequestHandler(requestContext);
  const url = requestContext.requestURL;

  ({
    response,
    attempt: retryCount,
    createdAt,
    skip: retrySkipped,
  } = await retryRequest(
    url,
    options,
    retry.attempts,
    retry.onStatusCodes,
    requestTimeout,
    requestHandler,
    retry.useRetryAfterHeader
  ));

  // Check if sync hooks are available
  // This will be used to determine if we need to parse the response body or simply passthrough the response as is
  const areSyncHooksAvailable = hooksService.areSyncHooksAvailable;

  const {
    response: mappedResponse,
    responseJson: mappedResponseJson,
    originalResponseJson,
  } = await responseHandler(
    c,
    response,
    isStreamingMode,
    providerOption,
    fn,
    url,
    false,
    gatewayParams,
    strictOpenAiCompliance,
    c.req.url,
    areSyncHooksAvailable,
    hookSpanId
  );
  captureAuditDebug(c, {
    provider_response_body: originalResponseJson,
    mapped_response_body: mappedResponseJson,
  });

  const { response: arhResponse, responseJson: finalResponseJson } =
    await afterRequestHookHandler(
      c,
      mappedResponse,
      mappedResponseJson,
      hookSpanId,
      retryAttemptsMade
    );

  const remainingRetryCount =
    (retry?.attempts || 0) - (retryCount || 0) - retryAttemptsMade;

  const isRetriableStatusCode = retry?.onStatusCodes?.includes(
    arhResponse.status
  );

  if (remainingRetryCount > 0 && !retrySkipped && isRetriableStatusCode) {
    return recursiveAfterRequestHookHandler(
      requestContext,
      options,
      (retryCount ?? 0) + 1 + retryAttemptsMade,
      hookSpanId,
      providerContext,
      hooksService
    );
  }

  let lastAttempt = (retryCount || 0) + retryAttemptsMade;
  if (
    (lastAttempt === (retry?.attempts || 0) && isRetriableStatusCode) ||
    retrySkipped
  ) {
    lastAttempt = -1; // All retry attempts exhausted without success.
  }

  const isSuccessfulResponse =
    arhResponse.status < 400 &&
    arhResponse.status !== 246 &&
    arhResponse.headers.get('x-portkey-cache-status') !== 'HIT';
  if (isSuccessfulResponse) {
    const usageJson = mappedResponseJson ?? originalResponseJson;
    const usage = usageJson ? extractUsageFromJson(usageJson) : null;
    if (usage) {
      await recordObservedUsage(c, usage, (c as any).get('policyUsageMeta'));
    }
  }

  return {
    mappedResponse: arhResponse,
    mappedResponseJson: finalResponseJson,
    retryCount: lastAttempt,
    createdAt,
    originalResponseJson,
  };
}

export async function beforeRequestHookHandler(
  c: Context,
  hookSpanId: string
): Promise<any> {
  let span: HookSpan;
  let isTransformed = false;
  try {
    const start = new Date();
    const hooksManager = c.get('hooksManager');
    const hooksResult = await hooksManager.executeHooks(
      hookSpanId,
      ['syncBeforeRequestHook'],
      {
        env: env(c),
        getFromCacheByKey: c.get('getFromCacheByKey'),
        putInCacheWithValue: c.get('putInCacheWithValue'),
      }
    );
    span = hooksManager.getSpan(hookSpanId) as HookSpan;
    isTransformed = span.getContext().request.isTransformed;

    if (hooksResult.shouldDeny) {
      return {
        response: new Response(
          JSON.stringify({
            error: {
              message:
                'The guardrail checks defined in the config failed. You can find more information in the `hook_results` object.',
              type: 'hooks_failed',
              param: null,
              code: null,
            },
            hook_results: {
              before_request_hooks: hooksResult.results,
              after_request_hooks: [],
            },
          }),
          {
            status: 446,
            headers: { 'content-type': 'application/json' },
          }
        ),
        createdAt: start,
        transformedBody: isTransformed ? span.getContext().request.json : null,
      };
    }
  } catch (err) {
    console.error('beforeRequestHookHandler error: ', err);
    return { error: err };
  }
  return {
    transformedBody: isTransformed ? span.getContext().request.json : null,
  };
}
