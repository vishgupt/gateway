import { existsSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

const MIME_TYPES: Record<string, string> = {
  js: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
  json: 'application/json',
  png: 'image/png',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
};

export function mountUi(app: any): void {
  const distDir =
    process.env.UI_DIST_DIR ??
    resolve(process.cwd(), 'control-plane/packages/ui/dist');
  const indexPath = join(distDir, 'index.html');
  if (!existsSync(indexPath)) return;

  app.use('/assets/*', (c: any, next: any) => {
    const rel = c.req.path.slice('/assets/'.length);
    if (!rel || rel.includes('..')) return next();
    const filePath = join(distDir, 'assets', rel);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return next();
    const ext = filePath.split('.').pop() ?? '';
    return c.body(readFileSync(filePath), 200, {
      'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
    });
  });

  app.get('*', (c: any, next: any) => {
    const path = c.req.path;
    if (
      path.startsWith('/v1/') ||
      path.startsWith('/assets/') ||
      path === '/health'
    ) {
      return next();
    }
    return c.html(readFileSync(indexPath, 'utf8'));
  });
}
