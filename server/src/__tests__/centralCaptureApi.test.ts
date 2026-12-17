import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
  },
}));

const origin = 'http://192.168.0.131:5173';
const approvedUrl = 'https://mail.google.com/mail/u/0/#inbox';
const secondApprovedUrl = 'https://www.example.com/path?q=1#section';

let app: ReturnType<(typeof import('../app.js'))['createApp']>;
let clearCentralCaptureJobsForTests: typeof import('../services/centralCaptureQueue.js')['clearCentralCaptureJobsForTests'];
let receiveExtensionResult: typeof import('../services/centralCaptureQueue.js')['receiveExtensionResult'];
let setExtensionConnection: typeof import('../services/centralCaptureQueue.js')['setExtensionConnection'];

beforeAll(async () => {
  vi.stubEnv('ALLOWED_FRONTEND_ORIGINS', origin);
  vi.stubEnv('CAPTURE_ALLOWED_CLIENT_CIDRS', '127.0.0.1/32,::1/128');
  vi.resetModules();
  const server = await import('../app.js');
  const queue = await import('../services/centralCaptureQueue.js');
  app = server.createApp();
  clearCentralCaptureJobsForTests = queue.clearCentralCaptureJobsForTests;
  receiveExtensionResult = queue.receiveExtensionResult;
  setExtensionConnection = queue.setExtensionConnection;
});

beforeEach(() => {
  clearCentralCaptureJobsForTests();
});

afterAll(() => {
  clearCentralCaptureJobsForTests();
  vi.unstubAllEnvs();
});

function postJob(url = approvedUrl, captureMode?: 'REQUESTED_URL' | 'CURRENT_PAGE') {
  return request(app)
    .post('/api/jobs')
    .set('Origin', origin)
    .send({ url, ...(captureMode ? { captureMode } : {}) });
}

describe('central capture API', () => {
  it('reports the central backend and extension connection state', async () => {
    const disconnected = await request(app).get('/api/central/status').set('Origin', origin);
    expect(disconnected.status).toBe(200);
    expect(disconnected.body).toMatchObject({ backendConnected: true, chromeConnected: false });

    setExtensionConnection(() => {});
    const connected = await request(app).get('/api/central/status').set('Origin', origin);
    expect(connected.body.chromeConnected).toBe(true);
  });

  it('accepts universal public HTTP and HTTPS URLs and preserves paths and fragments', async () => {
    const accepted = await postJob();
    expect(accepted.status).toBe(202);
    expect(accepted.body).toMatchObject({
      status: 'PENDING',
      sourceUrl: approvedUrl,
      queuePosition: 1,
    });
    expect(accepted.body.ownerToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(accepted.body).not.toHaveProperty('dataUrl');

    const second = await postJob(secondApprovedUrl);
    expect(second.status).toBe(202);
    expect(second.body.sourceUrl).toBe(secondApprovedUrl);
    expect((await postJob('javascript:alert(1)')).status).toBe(400);
    expect((await postJob('not-a-url')).status).toBe(400);
  });

  it('requires an allowed application Origin for capture requests', async () => {
    const response = await request(app).post('/api/jobs').send({ url: approvedUrl });
    expect(response.status).toBe(403);
  });

  it('rejects oversized request bodies', async () => {
    const response = await request(app)
      .post('/api/jobs')
      .set('Origin', origin)
      .send({ url: approvedUrl, padding: 'x'.repeat(12000) });
    expect(response.status).toBe(413);
    expect(response.body.error).toBe('Request body is too large.');
  });

  it('queues concurrent requests and keeps their job ownership separate', async () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const [first, second] = await Promise.all([
      postJob(approvedUrl),
      postJob(secondApprovedUrl),
    ]);

    expect(first.body.jobId).not.toBe(second.body.jobId);
    expect(first.body.status).toBe('PROCESSING');
    expect(second.body.status).toBe('PENDING');
    expect(second.body.queuePosition).toBe(2);
    expect(sent).toHaveLength(1);

    const unauthorized = await request(app)
      .get(`/api/jobs/${first.body.jobId}`)
      .set('Origin', origin)
      .set('Authorization', `Bearer ${second.body.ownerToken}`);
    expect(unauthorized.status).toBe(404);
  });

  it('passes manual refresh capture mode through the sequential queue', async () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const created = await postJob(approvedUrl, 'CURRENT_PAGE');
    expect(created.status).toBe(202);
    expect(sent[0]).toMatchObject({
      type: 'CAPTURE_JOB',
      url: approvedUrl,
      captureMode: 'CURRENT_PAGE',
    });
  });

  it('delivers the PNG only to a requester with the matching owner token', async () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const created = await postJob();
    receiveExtensionResult({
      jobId: created.body.jobId,
      result: {
        dataUrl: 'data:image/png;base64,cG5n',
        width: 1280,
        height: 900,
        finalUrl: approvedUrl,
        capturedAt: new Date().toISOString(),
        warnings: [],
      },
    });

    const denied = await request(app)
      .get(`/api/jobs/${created.body.jobId}/image`)
      .set('Origin', origin);
    expect(denied.status).toBe(404);

    const delivered = await request(app)
      .get(`/api/jobs/${created.body.jobId}/image`)
      .set('Origin', origin)
      .set('Authorization', `Bearer ${created.body.ownerToken}`);
    expect(delivered.status).toBe(200);
    expect(delivered.headers['content-type']).toMatch(/image\/png/);
    expect(delivered.body).toEqual(Buffer.from('png'));
    expect(delivered.headers['cache-control']).toContain('no-store');
    expect(sent[0]).toMatchObject({ type: 'CAPTURE_JOB', url: approvedUrl });
  });

  it('returns a clear website login-required error from the extension', async () => {
    setExtensionConnection(() => {});
    const created = await postJob();
    receiveExtensionResult({ jobId: created.body.jobId, error: { code: 'LOGIN_REQUIRED' } });

    const status = await request(app)
      .get(`/api/jobs/${created.body.jobId}`)
      .set('Origin', origin)
      .set('Authorization', `Bearer ${created.body.ownerToken}`);
    expect(status.body).toMatchObject({
      status: 'FAILED',
      error: 'Login is required on this website in the central Chrome profile. Sign in there and retry.',
      errorCode: 'LOGIN_REQUIRED',
    });
  });

  it('applies the capture rate limit', async () => {
    const responses = await Promise.all(Array.from({ length: 16 }, () => postJob()));
    expect(responses.some((response) => response.status === 429)).toBe(true);
  });
});
