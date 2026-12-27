import { readFileSync } from 'fs';
import { spawn } from 'child_process';
import { parseYaml } from '../scripts/yaml.mjs';

const configPath =
  process.env.CONTROL_PLANE_CONFIG || '/app/docker/config/control-plane.yaml';
const config = parseYaml(readFileSync(configPath, 'utf8'));
const args = process.argv.slice(2);
const target = args[0] ?? '';
const env = { ...process.env };

if (config.postgres?.url) env.DATABASE_URL = config.postgres.url;
if (config.redis?.url) env.REDIS_URL = config.redis.url;

if (config.manifestSigning) {
  const signing = config.manifestSigning;
  if (signing.keyId) env.MANIFEST_SIGNING_KEY_ID = String(signing.keyId);
  if (signing.privateKeyFile) {
    env.MANIFEST_SIGNING_PRIVATE_KEY = readFileSync(
      signing.privateKeyFile,
      'utf8'
    ).trim();
  } else if (signing.privateKeyEnv && process.env[signing.privateKeyEnv]) {
    env.MANIFEST_SIGNING_PRIVATE_KEY = process.env[signing.privateKeyEnv];
  }
  if (
    (target.includes('admin-api/src/index.ts') ||
      target.includes('config-service/src/index.ts')) &&
    !env.MANIFEST_SIGNING_PRIVATE_KEY
  ) {
    console.error('MANIFEST_SIGNING_PRIVATE_KEY is required');
    process.exit(1);
  }
}

if (target.includes('admin-api/src/index.ts')) {
  env.PORT = String(config.adminApi?.port ?? env.PORT ?? 8790);
} else if (target.includes('config-service/src/index.ts')) {
  env.PORT = String(config.configService?.port ?? env.PORT ?? 8791);
} else if (target.includes('migrate-cli.ts')) {
  if (!env.MIGRATIONS_DIR) env.MIGRATIONS_DIR = '/app/control-plane/migrations';
}

const child = spawn(
  process.execPath,
  ['node_modules/tsx/dist/cli.mjs', ...args],
  { stdio: 'inherit', env }
);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
