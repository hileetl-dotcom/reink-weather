import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, resolveWebDistDir } from '../src/app.js';

describe('Web UI static serving', () => {
  let tempRoot: string;
  let distDir: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'reink-weather-web-static-'));
    distDir = join(tempRoot, 'dist');
    mkdirSync(join(distDir, 'assets'), { recursive: true });
    writeFileSync(
      join(distDir, 'index.html'),
      '<!doctype html><html><body><div id="root">reink-weather</div></body></html>',
      'utf8',
    );
    writeFileSync(
      join(distDir, 'assets', 'app-abc123.js'),
      'console.log("reink-weather");',
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  describe('resolveWebDistDir', () => {
    it('returns defaultDir when envValue is unset and index.html exists', () => {
      expect(resolveWebDistDir({ defaultDir: distDir })).toBe(distDir);
    });

    it('returns undefined when defaultDir does not contain index.html', () => {
      expect(resolveWebDistDir({ defaultDir: join(tempRoot, 'missing') })).toBeUndefined();
    });

    it.each(['false', '0', 'disabled', 'none', ' FALSE '])(
      'disables static serving when envValue is %s',
      (value) => {
        expect(resolveWebDistDir({ envValue: value, defaultDir: distDir })).toBeUndefined();
      },
    );

    it('resolves custom relative envValue against cwd', () => {
      expect(
        resolveWebDistDir({
          envValue: './dist',
          defaultDir: join(tempRoot, 'unused'),
          cwd: tempRoot,
        }),
      ).toBe(distDir);
    });

    it('returns undefined when custom envValue directory lacks index.html', () => {
      const emptyDir = join(tempRoot, 'empty');
      mkdirSync(emptyDir, { recursive: true });
      expect(
        resolveWebDistDir({
          envValue: emptyDir,
          defaultDir: distDir,
        }),
      ).toBeUndefined();
    });
  });

  describe('createApp with webDistDir', () => {
    it('serves index.html, hashed assets, and SPA fallback while preserving /api routes', async () => {
      const app = createApp({ webDistDir: distDir });

      // 1. Root serves index.html with no-cache
      const rootRes = await app.request('/');
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toContain('text/html');
      expect(rootRes.headers.get('cache-control')).toBe('no-cache');
      expect(await rootRes.text()).toContain('reink-weather');

      // 2. HEAD / succeeds with empty body
      const headRes = await app.request('/', { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('cache-control')).toBe('no-cache');
      expect(await headRes.text()).toBe('');

      // 3. Vite hashed asset gets immutable cache header
      const assetRes = await app.request('/assets/app-abc123.js');
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toContain('javascript');
      expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(await assetRes.text()).toContain('console.log');

      // 4. SPA client-side route without extension falls back to index.html
      const spaRes = await app.request('/kindle');
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toContain('text/html');
      expect(spaRes.headers.get('cache-control')).toBe('no-cache');
      expect(await spaRes.text()).toContain('id="root"');

      // 5. Missing file with extension returns 404 JSON (not index.html)
      const missingAssetRes = await app.request('/assets/does-not-exist.js');
      expect(missingAssetRes.status).toBe(404);
      const missingAssetBody = (await missingAssetRes.json()) as { error: { code: string } };
      expect(missingAssetBody.error.code).toBe('NOT_FOUND');

      // 6. Existing /api endpoints continue to work
      const healthRes = await app.request('/api/health');
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { status: string };
      expect(healthBody.status).toBe('ok');

      // 7. Unknown /api routes return 404 JSON (never SPA fallback)
      const api404Res = await app.request('/api/does-not-exist');
      expect(api404Res.status).toBe(404);
      const api404Body = (await api404Res.json()) as { error: { code: string } };
      expect(api404Body.error.code).toBe('NOT_FOUND');

      // 8. Non-GET/HEAD requests on non-API routes return 404 JSON
      const postRes = await app.request('/kindle', { method: 'POST' });
      expect(postRes.status).toBe(404);
      const postBody = (await postRes.json()) as { error: { code: string } };
      expect(postBody.error.code).toBe('NOT_FOUND');
    });

    it('keeps API-only 404 behavior when webDistDir is omitted or missing index.html', async () => {
      const apiOnlyApp = createApp();
      const res1 = await apiOnlyApp.request('/');
      expect(res1.status).toBe(404);

      const missingDistApp = createApp({ webDistDir: join(tempRoot, 'not-built') });
      const res2 = await missingDistApp.request('/');
      expect(res2.status).toBe(404);
    });
  });
});
