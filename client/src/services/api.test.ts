import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelCentralCaptureJob,
  captureChromeUrl,
  checkChromeExtension,
  ChromeExtensionError,
  createCentralCaptureJob,
  getCentralCaptureImage,
  getCentralCaptureJob,
  getCentralCaptureStatus,
  refreshChromeTab,
} from './api';

const screenshot = {
  tabId: 31,
  dataUrl: 'data:image/png;base64,cG5n',
  width: 1200,
  height: 2400,
  sourceUrl: 'https://mail.google.com/mail/u/0/#inbox',
  finalUrl: 'https://mail.google.com/mail/u/0/#inbox',
  capturedAt: '2026-01-01T00:00:00.000Z',
  warnings: [],
};

function respondToExtensionRequest(result: unknown) {
  return vi.spyOn(window, 'postMessage').mockImplementation((message) => {
    const request = message as { requestId: string };
    queueMicrotask(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: {
          channel: 'website-screenshot-response',
          requestId: request.requestId,
          ok: true,
          result,
        },
      }));
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Chrome extension API bridge', () => {
  it('detects an installed extension that responds to the readiness ping', async () => {
    const postMessage = respondToExtensionRequest({ ready: true });

    await expect(checkChromeExtension()).resolves.toEqual({ ready: true });

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'website-screenshot-request',
      type: 'PING',
    }), window.location.origin);
  });

  describe('central capture API', () => {
    it('uses the configured central API URL for status and capture creation', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({
          backendConnected: true,
          chromeConnected: false,
          queueLength: 0,
          processing: false,
        }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          jobId: 'job-123',
          ownerToken: 'private-job-token',
          status: 'PENDING',
        }), { status: 202 }));

      await expect(getCentralCaptureStatus()).resolves.toMatchObject({ backendConnected: true, chromeConnected: false });
      await expect(createCentralCaptureJob(screenshot.sourceUrl)).resolves.toMatchObject({
        jobId: 'job-123',
        ownerToken: 'private-job-token',
      });

      expect(fetch).toHaveBeenNthCalledWith(1, 'http://localhost:3001/api/central/status', { cache: 'no-store' });
      expect(fetch).toHaveBeenNthCalledWith(2, 'http://localhost:3001/api/jobs', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: screenshot.sourceUrl, captureMode: 'REQUESTED_URL' }),
      }));
    });

    it('uses the per-job owner token for status, screenshot delivery, and cancellation', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ jobId: 'job/1', status: 'COMPLETED' }), { status: 200 }))
        .mockResolvedValueOnce(new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jobId: 'job/1', status: 'FAILED' }), { status: 200 }));

      await getCentralCaptureJob('job/1', 'job-owner-secret');
      await expect(getCentralCaptureImage('job/1', 'job-owner-secret')).resolves.toBeInstanceOf(Blob);
      await cancelCentralCaptureJob('job/1', 'job-owner-secret');

      expect(fetch).toHaveBeenNthCalledWith(1, 'http://localhost:3001/api/jobs/job%2F1', expect.objectContaining({
        headers: { Authorization: 'Bearer job-owner-secret' },
        cache: 'no-store',
      }));
      expect(fetch).toHaveBeenNthCalledWith(2, 'http://localhost:3001/api/jobs/job%2F1/image', expect.objectContaining({
        headers: { Authorization: 'Bearer job-owner-secret' },
        cache: 'no-store',
      }));
      expect(fetch).toHaveBeenNthCalledWith(3, 'http://localhost:3001/api/jobs/job%2F1', expect.objectContaining({
        method: 'DELETE',
        headers: { Authorization: 'Bearer job-owner-secret' },
      }));
    });
  });

  it('reports an extension runtime that is unavailable', async () => {
    vi.spyOn(window, 'postMessage').mockImplementation((message) => {
      const request = message as { requestId: string };
      queueMicrotask(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            channel: 'website-screenshot-response',
            requestId: request.requestId,
            ok: false,
            error: { code: 'EXTENSION_UNAVAILABLE' },
          },
        }));
      });
    });

    await expect(checkChromeExtension()).rejects.toMatchObject({
      name: 'ChromeExtensionError',
      code: 'EXTENSION_UNAVAILABLE',
      message: expect.stringContaining('switch it on'),
    });
  });

  it('treats a readiness-ping timeout as an unavailable or disabled extension', async () => {
    vi.useFakeTimers();
    const request = checkChromeExtension();
    const rejection = expect(request).rejects.toMatchObject({
      name: 'ChromeExtensionError',
      code: 'EXTENSION_UNAVAILABLE',
      message: expect.stringContaining('chrome://extensions'),
    });

    await vi.advanceTimersByTimeAsync(2500);

    await rejection;
  });

  it('reports a timed-out extension message as retryable', async () => {
    vi.useFakeTimers();
    const request = captureChromeUrl(screenshot.sourceUrl);
    const rejection = request.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(120000);

    const error = await rejection;
    expect(error).toBeInstanceOf(ChromeExtensionError);
    expect(error).toMatchObject({ code: 'EXTENSION_TIMEOUT' });
  });

  it('sends the URL capture request to the extension instead of the backend', async () => {
    const postMessage = respondToExtensionRequest(screenshot);
    const fetch = vi.spyOn(globalThis, 'fetch');

    await expect(captureChromeUrl(screenshot.sourceUrl)).resolves.toEqual(screenshot);

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'website-screenshot-request',
      type: 'CAPTURE_URL',
      url: screenshot.sourceUrl,
    }), window.location.origin);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks the extension to refresh by the captured tab ID', async () => {
    const postMessage = respondToExtensionRequest(screenshot);

    await expect(refreshChromeTab(screenshot.tabId)).resolves.toEqual(screenshot);

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'website-screenshot-request',
      type: 'REFRESH_TAB',
      tabId: screenshot.tabId,
    }), window.location.origin);
  });
});
