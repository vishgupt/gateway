import { readFileSync } from 'fs';
import { spawn } from 'child_process';
import { parseYaml } from '../scripts/yaml.mjs';

const configPath =
  process.env.DATA_PLANE_CONFIG || '/app/docker/config/data-plane.yaml';
const config = parseYaml(readFileSync(configPath, 'utf8'));
const env = { ...process.env };
const controlPlane = config.controlPlane ?? {};

if (controlPlane.configServiceUrl) {
  env.CONFIG_SERVICE_URL = controlPlane.configServiceUrl;
}
if (controlPlane.configSyncPollMs !== undefined) {
  env.CONFIG_SYNC_POLL_MS = String(controlPlane.configSyncPollMs);
}
if (config.redis?.url) env.REDIS_CONNECTION_STRING = config.redis.url;

const verification = controlPlane.manifestVerification;
if (verification) {
  if (verification.publicKeys) {
    env.MANIFEST_PUBLIC_KEYS = JSON.stringify(verification.publicKeys);
  } else if (
    verification.publicKeysEnv &&
    process.env[verification.publicKeysEnv]
  ) {
    env.MANIFEST_PUBLIC_KEYS = process.env[verification.publicKeysEnv];
  }
  if (!env.MANIFEST_PUBLIC_KEYS) {
    console.error('MANIFEST_PUBLIC_KEYS is required');
    process.exit(1);
  }
  try {
    const parsed = JSON.parse(env.MANIFEST_PUBLIC_KEYS);
    if (!parsed || typeof parsed !== 'object' || !Object.keys(parsed).length) {
      throw new Error('empty');
    }
  } catch {
    console.error('MANIFEST_PUBLIC_KEYS must be a non-empty JSON object');
    process.exit(1);
  }
}

const port = config.port ?? 8787;
const args = [
  'build/start-server.js',
  '--headless',
  `--port=${port}`,
  ...process.argv.slice(2),
];

const child = spawn(process.execPath, args, { stdio: 'inherit', env });

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
