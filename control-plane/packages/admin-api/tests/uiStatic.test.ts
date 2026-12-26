import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';

describe('ui static serving', () => {
  let dir: string;
  let prevDist: string | undefined;
  let app: ReturnType<typeof createAdminApp>;

  beforeAll(() => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    dir = mkdtempSync(join(tmpdir(), 'ui-dist-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html><body>console</body></html>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1);');
    prevDist = process.env.UI_DIST_DIR;
    process.env.UI_DIST_DIR = dir;
    app = createAdminApp({
      pool: { query: async () => ({ rows: [] }) },
    });
  });

  afterAll(() => {
    if (prevDist === undefined) delete process.env.UI_DIST_DIR;
    else process.env.UI_DIST_DIR = prevDist;
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves index, assets and spa fallback', async () => {
    const root = await app.request('/');
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('console');

    const spa = await app.request('/routing-configs');
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('console');

    const asset = await app.request('/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('console.log(1)');

    const health = await app.request('/health');
    expect(((await health.json()) as any).ok).toBe(true);
  });

  it('returns JSON 404 for unknown admin API routes', async () => {
    const token = await signAdminToken({
      orgId: 'o',
      workspaceId: 'w',
      role: 'org_admin',
    });
    const res = await app.request('/v1/admin/nope', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
