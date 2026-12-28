import { readFileSync } from 'fs';
import { join } from 'path';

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
});
