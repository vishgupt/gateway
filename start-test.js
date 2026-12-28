import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';

console.log('Starting the application...');

const { publicKey } = generateKeyPairSync('ed25519');
const publicKeyBase64 = publicKey
  .export({ type: 'spki', format: 'der' })
  .toString('base64');

const app = spawn('node', ['build/start-server.js', '--headless'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CONFIG_SERVICE_URL: process.env.CONFIG_SERVICE_URL || 'http://127.0.0.1:1',
    CONFIG_SERVICE_TOKEN: process.env.CONFIG_SERVICE_TOKEN || 'test-token',
    MANIFEST_PUBLIC_KEYS:
      process.env.MANIFEST_PUBLIC_KEYS ||
      JSON.stringify({ 'start-test-key': publicKeyBase64 }),
    CONFIG_SYNC_POLL_MS: process.env.CONFIG_SYNC_POLL_MS || '60000',
  },
});

app.on('exit', (err) => {
  console.error('Failed to start the app:', err);
  process.exit(1);
});

app.on('spawn', () => {
  console.log('App started successfully');
  setTimeout(() => {
    app.kill();
    process.exit(0);
  }, 3000);
});
