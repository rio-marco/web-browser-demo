import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../utils/urlValidation.js', () => ({
  assertSafePublicHttpUrl: vi.fn(async (input: string) => {
    const u = new URL(input);
    if (!['http:', 'https:'].includes(u.protocol)) throw Object.assign(new Error('Only HTTP and HTTPS URLs are supported.'), { statusCode: 400 });
    return u;
  }),
  isAllowedNavigationUrl: vi.fn(() => true),
}));

vi.mock('../services/captureService.js', () => ({
  assertCanCreateSession: vi.fn(),
  captureScreenshot: vi.fn(),
  getCaptureImagePath: vi.fn(),
  getPublicScreenshotMeta: vi.fn(),
  inspectSessionLogin: vi.fn(async () => ({ authenticated: true, finalUrl: 'https://example.com' })),
  openLoginBrowser: vi.fn(async () => ({ loginUrl: 'https://example.com/login', message: 'ok', authenticated: false, resumed: false })),
  refreshCapture: vi.fn(),
  runPreparation: vi.fn(async () => {}),
}));

import { createApp } from '../app.js';
import { inspectSessionLogin, runPreparation } from '../services/captureService.js';

describe('API', () => {
  it('health check works', async () => {
    const app = createApp();
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('rejects invalid URL on prepare', async () => {
    const app = createApp();
    const res = await request(app).post('/api/captures/prepare').send({ url: 'javascript:alert(1)' });
    expect(res.status).toBe(400);
  });

  it('accepts valid prepare request and starts preparation', async () => {
    const app = createApp();
    const res = await request(app).post('/api/captures/prepare').send({ url: 'https://example.com' });
    expect(res.status).toBe(202);
    expect(res.body.captureId).toBeTruthy();
    expect(runPreparation).toHaveBeenCalled();
  });

  it('returns 404 for unknown session', async () => {
    const app = createApp();
    const res = await request(app).get('/api/captures/nope/status');
    expect(res.status).toBe(404);
  });

  it('does not resume while the dedicated browser is not signed in', async () => {
    vi.mocked(inspectSessionLogin).mockResolvedValueOnce({ authenticated: false, finalUrl: 'https://accounts.google.com/v3/signin' });
    const app = createApp();
    const prep = await request(app).post('/api/captures/prepare').send({ url: 'https://example.com' });
    const res = await request(app).post(`/api/captures/${prep.body.captureId}/resume`).send({ url: 'https://example.com' });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/still not signed in/i);
  });
});
