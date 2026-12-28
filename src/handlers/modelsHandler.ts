import { Context, Next } from 'hono';
import { HEADER_KEYS } from '../globals';
import { env } from 'hono/adapter';

export const modelsHandler = async (context: Context, next: Next) => {
  const apiKey = context.req.header(HEADER_KEYS.API_KEY);
  const controlPlaneURL = env(context).ALBUS_BASEPATH;

  if (!apiKey) {
    return context.json({ status: 'failure', error: 'missing_api_key' }, 401);
  }
  if (!controlPlaneURL) {
    return context.json(
      { status: 'failure', error: 'models_unavailable' },
      503
    );
  }

  const urlObject = new URL(context.req.url);
  const requestRoute = `${controlPlaneURL}${context.req.path.replace(
    '/v1/',
    '/v2/'
  )}${urlObject.search}`;

  const resp = await fetch(requestRoute, {
    method: context.req.method,
    headers: {
      [HEADER_KEYS.API_KEY]: apiKey,
    },
  });

  return new Response(resp.body, {
    status: resp.status,
    headers: {
      'content-type': 'application/json',
    },
  });
};
