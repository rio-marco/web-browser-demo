import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const prevAllowLocalhost = process.env.ALLOW_LOCALHOST;
const prevHeadless = process.env.HEADLESS;
const prevScreenshotDir = process.env.SCREENSHOT_DIR;
process.env.ALLOW_LOCALHOST = 'true';
process.env.HEADLESS = 'true';
process.env.SCREENSHOT_DIR = path.resolve(process.cwd(), '../screenshots-test');

const { createApp } = await import('../app.js');
const { cleanupExpiredSessions, deleteSession } = await import('../services/captureStore.js');

function makeFixtureServer() {
  let ticks = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://192.168.0.131');
    if (url.pathname === '/') {
      ticks++;
      const dynamic = `Dynamic content tick ${ticks}`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Fixture Page</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 0; }
    .section { padding: 24px; border-bottom: 1px solid #ddd; }
    .spacer { height: 1200px; background: linear-gradient(#fafafa, #eee); }
    .collapsed { display: none; }
    .collapsed.open { display: block; }
    img { display: block; width: 300px; height: 200px; margin: 12px 0; }
  </style>
</head>
<body>
  <div class="section">
    <h1>Fixture Page</h1>
    <p id="dynamic">${dynamic}</p>
    <button id="toggle" aria-expanded="false" aria-controls="more">Show more details</button>
    <div id="more" class="collapsed">
      <p id="more-text">Hidden details now visible</p>
      <img id="lazy1" loading="lazy" src="/img/1" alt="img1" />
    </div>
    <details id="native-details">
      <summary>Native details</summary>
      <p id="native-content">Native details content</p>
    </details>
  </div>
  <div class="spacer">Scroll area</div>
  <div class="section" id="bottom">
    <h2>Bottom section</h2>
    <img id="lazy2" loading="lazy" src="/img/2" alt="img2" />
  </div>
  <script>
    const btn = document.getElementById('toggle');
    const more = document.getElementById('more');
    btn.addEventListener('click', () => {
      const open = more.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? 'Hide details' : 'Show more details';
    });
  </script>
</body>
</html>`);
      return;
    }

    if (url.pathname.startsWith('/img/')) {
      // simple SVG image
      const id = url.pathname.split('/').pop();
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='300' height='200'><rect width='100%' height='100%' fill='#4a90e2'/><text x='50%' y='50%' dominant-baseline='middle' text-anchor='middle' fill='white' font-size='28'>Image ${id}</text></svg>`;
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(svg);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });
  return { server, getTicks: () => ticks };
}

async function waitForReady(app: any, captureId: string, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request(app).get(`/api/captures/${captureId}/status`);
    if (res.status !== 200) throw new Error(`status ${res.status}`);
    const s = res.body;
    if (s.status === 'ready') return s;
    if (s.status === 'auth_required') throw new Error('auth required unexpectedly');
    if (s.status === 'failed') throw new Error(`preparation failed: ${s.error}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('timeout waiting for ready');
}

describe('capture e2e (local fixture)', () => {
  const app = createApp();
  const fixture = makeFixtureServer();
  let baseUrl = '';
  let captureId = '';

  beforeAll(async () => {
    await fs.mkdir(path.resolve(process.cwd(), '../screenshots-test'), { recursive: true });
    await new Promise<void>((resolve) => fixture.server.listen(0, '192.168.0.131', () => resolve()));
    const addr = fixture.server.address() as any;
    baseUrl = `http://192.168.0.131:${addr.port}`;
  }, 60000);

  afterAll(async () => {
    if (captureId) await deleteSession(captureId).catch(() => {});
    await cleanupExpiredSessions().catch(() => {});
    await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
    await fs.rm(path.resolve(process.cwd(), '../screenshots-test'), { recursive: true, force: true });
    if (prevAllowLocalhost === undefined) delete process.env.ALLOW_LOCALHOST; else process.env.ALLOW_LOCALHOST = prevAllowLocalhost;
    if (prevHeadless === undefined) delete process.env.HEADLESS; else process.env.HEADLESS = prevHeadless;
    if (prevScreenshotDir === undefined) delete process.env.SCREENSHOT_DIR; else process.env.SCREENSHOT_DIR = prevScreenshotDir;
  }, 60000);

  it('prepares, captures, and refreshes a real page', async () => {
    const prep = await request(app).post('/api/captures/prepare').send({ url: `${baseUrl}/` });
    expect(prep.status).toBe(202);
    captureId = prep.body.captureId;
    expect(captureId).toBeTruthy();

    const ready = await waitForReady(app, captureId);
    expect(ready.status).toBe('ready');
    const stepStatuses = Object.fromEntries(ready.steps.map((s: any) => [s.id, s.status]));
    expect(['completed', 'warning']).toContain(stepStatuses.load);
    expect(['completed', 'warning']).toContain(stepStatuses.expand);
    expect(['completed', 'warning']).toContain(stepStatuses.images);
    expect(['completed', 'warning']).toContain(stepStatuses.prepare);

    const shot1 = await request(app).post(`/api/captures/${captureId}/screenshot`);
    expect(shot1.status).toBe(200);
    expect(shot1.body.screenshotUrl).toContain(`/api/captures/${captureId}/image`);
    expect(shot1.body.width).toBeGreaterThan(100);
    expect(shot1.body.height).toBeGreaterThan(1000); // full page should include bottom section

    const img1 = await request(app).get(`/api/captures/${captureId}/image`);
    expect(img1.status).toBe(200);
    expect(img1.headers['content-type']).toContain('image/png');
    expect(img1.body.length).toBeGreaterThan(1000);

    const beforeTicks = fixture.getTicks();

    const refresh = await request(app).post(`/api/captures/${captureId}/refresh`);
    expect(refresh.status).toBe(200);
    expect(refresh.body.capturedAt).toBeTruthy();
    expect(new Date(refresh.body.capturedAt).getTime()).toBeGreaterThanOrEqual(new Date(shot1.body.capturedAt).getTime());
    expect(fixture.getTicks()).toBeGreaterThan(beforeTicks); // page was actually reloaded

    const img2 = await request(app).get(`/api/captures/${captureId}/image?v=2`);
    expect(img2.status).toBe(200);
    expect(img2.headers['content-type']).toContain('image/png');
    expect(img2.body.length).toBeGreaterThan(1000);

    // metadata changed
    expect(refresh.body.screenshotUrl).not.toBe(shot1.body.screenshotUrl);
  }, 120000);
});
