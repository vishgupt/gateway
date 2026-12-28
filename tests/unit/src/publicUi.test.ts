import { readFileSync } from 'fs';
import { join } from 'path';

jest.mock('jose', () => ({
  jwtVerify: jest.fn(),
  importJWK: jest.fn(),
}));

import app from '../../../src/index';

describe('public UI log stream removal', () => {
  it('does not reference /log/stream or /public/logs', () => {
    const html = readFileSync(
      join(process.cwd(), 'src/public/index.html'),
      'utf8'
    );
    expect(html).not.toContain('/log/stream');
    expect(html).not.toContain('/public/logs');
    expect(html).not.toContain('EventSource');
  });

  it('does not serve removed log routes', async () => {
    const logStream = await app.request('/log/stream');
    expect(logStream.status).toBe(404);
    const publicLogs = await app.request('/public/logs');
    expect(publicLogs.status).toBe(404);
  });

  it('start-server does not register log routes or write startup output to stdout', () => {
    const server = readFileSync(
      join(process.cwd(), 'src/start-server.ts'),
      'utf8'
    );
    expect(server).not.toContain('/log/stream');
    expect(server).not.toContain('/public/logs');
    expect(server).not.toContain('process.stdout.write');
  });
});
