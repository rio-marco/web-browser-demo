import type { CaptureStatus, ChromeCaptureResult, ProgressEvent, ScreenshotMeta } from '../types';

let extensionRequestId = 0;

async function sendChromeExtensionRequest<T>(type: string, payload: { url?: string; tabId?: number }): Promise<T> {
  const requestId = `${Date.now()}-${++extensionRequestId}`;
  return new Promise<T>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      window.removeEventListener('message', onResponse);
      reject(new Error('Chrome extension did not respond. Load the unpacked extension, then reload this page.'));
    }, type === 'LIST_TABS' ? 2500 : 120000);

    const onResponse = (event: MessageEvent) => {
      if (
        event.source !== window
        || event.origin !== window.location.origin
        || event.data?.channel !== 'website-screenshot-response'
        || event.data.requestId !== requestId
      ) return;

      window.clearTimeout(timeout);
      window.removeEventListener('message', onResponse);
      if (!event.data.ok) {
        reject(new Error(event.data.error?.message || 'Chrome extension request failed.'));
        return;
      }
      resolve(event.data.result as T);
    };

    window.addEventListener('message', onResponse);
    window.postMessage({
      channel: 'website-screenshot-request',
      requestId,
      type,
      ...payload,
    }, window.location.origin);
  });
}

export function captureChromeUrl(url: string): Promise<ChromeCaptureResult> {
  return sendChromeExtensionRequest<ChromeCaptureResult>('CAPTURE_URL', { url });
}

export function refreshChromeTab(tabId: number): Promise<ChromeCaptureResult> {
  return sendChromeExtensionRequest<ChromeCaptureResult>('REFRESH_TAB', { tabId });
}

async function parseJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data && (data.error || data.message)) || `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export async function prepareCapture(url: string): Promise<{ captureId: string; status: string }> {
  const res = await fetch('/api/captures/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseJson(res);
}

export async function captureScreenshot(captureId: string): Promise<ScreenshotMeta> {
  const res = await fetch(`/api/captures/${encodeURIComponent(captureId)}/screenshot`, {
    method: 'POST',
  });
  return parseJson(res);
}

export async function refreshCapture(captureId: string): Promise<ScreenshotMeta> {
  const res = await fetch(`/api/captures/${encodeURIComponent(captureId)}/refresh`, {
    method: 'POST',
  });
  return parseJson(res);
}

export async function getStatus(captureId: string): Promise<CaptureStatus> {
  const res = await fetch(`/api/captures/${encodeURIComponent(captureId)}/status`);
  return parseJson(res);
}

export async function openLogin(captureId: string): Promise<{ ok: boolean; message: string; loginUrl?: string; authenticated?: boolean; resumed?: boolean }> {
  const res = await fetch(`/api/captures/${encodeURIComponent(captureId)}/login`, { method: 'POST' });
  return parseJson(res);
}

export async function deleteCapture(captureId: string): Promise<void> {
  await fetch(`/api/captures/${encodeURIComponent(captureId)}`, { method: 'DELETE' }).catch(() => {});
}

export function subscribeToEvents(captureId: string, onEvent: (e: ProgressEvent) => void, onError: (e: Event) => void) {
  const es = new EventSource(`/api/captures/${encodeURIComponent(captureId)}/events`);
  es.onmessage = (evt) => {
    try {
      onEvent(JSON.parse(evt.data));
    } catch {
      // ignore malformed
    }
  };
  es.onerror = onError;
  return es;
}
