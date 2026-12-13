import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

describe('dev server environment', () => {
  it('loads the optional .env.local into the server process through Node before Vite starts', () => {
    const dev = pkg.scripts.dev ?? '';
    expect(dev).toMatch(/^node --env-file-if-exists=\.env\.local /);
    expect(dev.indexOf('--env-file-if-exists')).toBeLessThan(dev.indexOf('vite'));
    expect(dev).toContain('--port 5190');
    expect(dev).toContain('--strictPort');
  });

  it('keeps the key file out of build and preview', () => {
    expect(pkg.scripts.build).not.toContain('env-file');
    expect(pkg.scripts.preview).not.toContain('env-file');
  });

  it('never hands the server key to the client bundle', () => {
    const config = read('vite.config.js');
    expect(config).not.toMatch(/\bdefine\b/);
    expect(config).not.toContain('VITE_GEMINI');
    expect(config).not.toMatch(/envPrefix/);
  });
});
