import { HealthResponseSchema } from '@weather/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('@weather/api - GET /api/health', () => {
  it('returns status ok with valid ISO timestamp', async () => {
    const app = createApp();
    const res = await app.request('/api/health');

    expect(res.status).toBe(200);

    const body = HealthResponseSchema.parse(await res.json());
    expect(body.status).toBe('ok');
    expect(body.service).toBe('@weather/api');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });
});
