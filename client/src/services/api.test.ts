import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureChromeUrl, refreshChromeTab } from './api';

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
