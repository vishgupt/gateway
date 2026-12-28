#!/usr/bin/env node

import { serve } from '@hono/node-server';

import app, { closeRuntimeResources } from './index';
import { Context } from 'hono';
import { createNodeWebSocket } from '@hono/node-ws';
import { realTimeHandlerNode } from './handlers/realtimeHandlerNode';
import { requestValidator } from './middlewares/requestValidator';
import conf from '../conf.json';
import { getDefaultAuditEmitter } from './middlewares/audit';
import { loadPublicKeys } from './middlewares/configResolver/protocol';
import {
  adminAuthLoginHandler,
  adminAuthSessionStatusHandler,
} from './middlewares/adminAuth';

// Extract the port number from the command line arguments
const defaultPort = 8787;
const args = process.argv.slice(2);
const portArg = args.find((arg) => arg.startsWith('--port='));
const port = portArg ? parseInt(portArg.split('=')[1]) : defaultPort;

const isHeadless = args.includes('--headless');
const hasAdminTokenKey = Object.prototype.hasOwnProperty.call(
  conf || {},
  'admin_token'
);

function assertControlPlaneStartupConfig(): void {
  if (!process.env.CONFIG_SERVICE_URL?.trim()) {
    console.error('CONFIG_SERVICE_URL is required');
    process.exit(1);
  }
  if (!process.env.MANIFEST_PUBLIC_KEYS?.trim()) {
    console.error('MANIFEST_PUBLIC_KEYS is required');
    process.exit(1);
  }
  try {
    loadPublicKeys();
  } catch (err: any) {
    console.error(err?.message ?? err);
    process.exit(1);
  }
}

assertControlPlaneStartupConfig();

// Setup static file serving only if not in headless mode
if (
  !isHeadless &&
  !(
    process.env.NODE_ENV === 'production' ||
    process.env.ENVIRONMENT === 'production'
  )
) {
  const setupStaticServing = async () => {
    const { join, dirname } = await import('path');
    const { fileURLToPath } = await import('url');
    const { readFileSync } = await import('fs');

    const scriptDir = dirname(fileURLToPath(import.meta.url));

    // Serve the index.html content directly for the public route
    const indexPath = join(scriptDir, 'public/index.html');
    const indexContent = readFileSync(indexPath, 'utf-8');

    const serveIndex = (c: Context) => {
      if (!hasAdminTokenKey) {
        return c.html(
          'Admin token is required to access the local gateway UI. Please set admin_token in conf.json. see <a href="https://github.com/Portkey-AI/gateway/discussions/1656">github discussion</a> for more details.'
        );
      }
      return c.html(indexContent);
    };

    // Set up routes
    app.post('/public/auth', adminAuthLoginHandler);
    app.get('/public/auth/session', adminAuthSessionStatusHandler);
    app.get('/public/', serveIndex);

    // Redirect `/public` to `/public/`
    app.get('/public', (c: Context) => {
      return c.redirect('/public/');
    });
  };

  // Initialize static file serving
  await setupStaticServing();
}

const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

app.get(
  '/v1/realtime',
  requestValidator,
  upgradeWebSocket(realTimeHandlerNode)
);

const server = serve({
  fetch: app.fetch,
  port: port,
});

const url = `http://localhost:${port}`;

injectWebSocket(server);

const writeStatus = (message: string) => {
  try {
    process.stderr.write(message);
  } catch {}
};

// All application/startup output goes to stderr so stdout stays NDJSON-only.
console.log = (...args: any[]) => console.error(...args);
console.info = (...args: any[]) => console.error(...args);
console.debug = (...args: any[]) => console.error(...args);

async function showLoadingAnimation() {
  if (isHeadless) return;
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;

  return new Promise((resolve) => {
    const interval = setInterval(() => {
      writeStatus(`\r${frames[i]} Starting AI Gateway...`);
      i = (i + 1) % frames.length;
    }, 80);

    setTimeout(() => {
      clearInterval(interval);
      writeStatus('\r');
      resolve(undefined);
    }, 1000);
  });
}

if (!isHeadless) {
  await showLoadingAnimation();
}

writeStatus('🚀 Your AI Gateway is running at:\n');
writeStatus(`   ${url}\n`);
if (!isHeadless) {
  writeStatus(`\n📱 UI: ${url}/public/\n`);
}
writeStatus('\n✨ Ready for connections!\n');

process.on('uncaughtException', (err) => {
  console.error('Unhandled exception', err);
});

process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection', err);
});

const SHUTDOWN_SERVER_TIMEOUT_MS = Number(
  process.env.SHUTDOWN_SERVER_TIMEOUT_MS || 5000
);
const SHUTDOWN_EMITTER_TIMEOUT_MS = Number(
  process.env.SHUTDOWN_EMITTER_TIMEOUT_MS || 3000
);
const SHUTDOWN_STDOUT_TIMEOUT_MS = Number(
  process.env.SHUTDOWN_STDOUT_TIMEOUT_MS || 1000
);
const SHUTDOWN_RESOURCES_TIMEOUT_MS = Number(
  process.env.SHUTDOWN_RESOURCES_TIMEOUT_MS || 1000
);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
  });
}

function closeHttpServer(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        (server as any).closeAllConnections?.();
      } catch {}
      finish();
    }, timeoutMs);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
    try {
      server.close(() => finish());
    } catch {
      finish();
      return;
    }
    try {
      (server as any).closeIdleConnections?.();
    } catch {}
  });
}

function flushStdout(timeoutMs: number): Promise<void> {
  const stdout = process.stdout;
  if (!stdout || typeof stdout.write !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
    try {
      stdout.write('', () => finish());
    } catch {
      finish();
    }
  });
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await closeHttpServer(SHUTDOWN_SERVER_TIMEOUT_MS);
  await Promise.race([
    getDefaultAuditEmitter()
      .close()
      .catch(() => {}),
    delay(SHUTDOWN_EMITTER_TIMEOUT_MS),
  ]);
  await flushStdout(SHUTDOWN_STDOUT_TIMEOUT_MS);
  await Promise.race([
    closeRuntimeResources().catch(() => {}),
    delay(SHUTDOWN_RESOURCES_TIMEOUT_MS),
  ]);
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
