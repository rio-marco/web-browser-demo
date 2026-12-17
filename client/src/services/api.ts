import type { CaptureStatus, CentralCaptureJob, CentralCaptureMode, CentralCaptureStatus, ChromeCaptureResult, ProgressEvent, ScreenshotMeta } from '../types';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || `${window.location.protocol}//${window.location.hostname}:3001`).replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

let extensionRequestId = 0;
const EXTENSION_UNAVAILABLE_MESSAGE = 'Chrome extension is unavailable in this profile. In chrome://extensions, use Developer mode and Load unpacked to select the project extension folder; if it is already installed, switch it on. Then reload this app page.';

export class ChromeExtensionError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = 'ChromeExtensionError';
  }
}

async function sendChromeExtensionRequest<T>(type: string, payload: { url?: string; tabId?: number }): Promise<T> {
  const requestId = `${Date.now()}-${++extensionRequestId}`;
  return new Promise<T>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      window.removeEventListener('message', onResponse);
      if (type === 'PING') {
        reject(new ChromeExtensionError(
          EXTENSION_UNAVAILABLE_MESSAGE,
          'EXTENSION_UNAVAILABLE',
        ));
      } else {
        reject(new ChromeExtensionError(
          'Chrome extension did not respond before the request timed out. Check that it is enabled in chrome://extensions, then retry.',
          'EXTENSION_TIMEOUT',
        ));
      }
    }, type === 'PING' ? 2500 : 120000);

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
        const code = event.data.error?.code || 'EXTENSION_ERROR';
        const message = code === 'EXTENSION_UNAVAILABLE'
          ? EXTENSION_UNAVAILABLE_MESSAGE
          : event.data.error?.message || 'Chrome extension request failed.';
        reject(new ChromeExtensionError(message, code));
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

export function checkChromeExtension(): Promise<{ ready: true }> {
  return sendChromeExtensionRequest<{ ready: true }>('PING', {});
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
  const res = await fetch(apiUrl('/api/captures/prepare'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseJson(res);
}

export async function captureScreenshot(captureId: string): Promise<ScreenshotMeta> {
  const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}/screenshot`), {
    method: 'POST',
  });
  return parseJson(res);
}

export async function refreshCapture(captureId: string): Promise<ScreenshotMeta> {
  const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}/refresh`), {
    method: 'POST',
  });
  return parseJson(res);
}

export async function getStatus(captureId: string): Promise<CaptureStatus> {
  const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}/status`));
  return parseJson(res);
}

export async function openLogin(captureId: string): Promise<{ ok: boolean; message: string; loginUrl?: string; authenticated?: boolean; resumed?: boolean }> {
  const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}/login`), { method: 'POST' });
  return parseJson(res);
}

export async function deleteCapture(captureId: string): Promise<void> {
  await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}`), { method: 'DELETE' }).catch(() => {});
}

export function subscribeToEvents(captureId: string, onEvent: (e: ProgressEvent) => void, onError: (e: Event) => void) {
  const es = new EventSource(apiUrl(`/api/captures/${encodeURIComponent(captureId)}/events`));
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

export async function getCentralCaptureStatus(): Promise<CentralCaptureStatus> {
  const res = await fetch(apiUrl('/api/central/status'), { cache: 'no-store' });
  return parseJson(res);
}

export async function createCentralCaptureJob(
  url: string,
  captureMode: CentralCaptureMode = 'REQUESTED_URL',
): Promise<CentralCaptureJob> {
  const res = await fetch(apiUrl('/api/jobs'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, captureMode }),
  });
  return parseJson(res);
}

export async function getCentralCaptureJob(jobId: string, ownerToken: string): Promise<CentralCaptureJob> {
  const res = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(jobId)}`), {
    headers: { Authorization: `Bearer ${ownerToken}` },
    cache: 'no-store',
  });
  return parseJson(res);
}

export async function getCentralCaptureImage(jobId: string, ownerToken: string): Promise<Blob> {
  const res = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(jobId)}/image`), {
    headers: { Authorization: `Bearer ${ownerToken}` },
    cache: 'no-store',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Screenshot request failed (${res.status}).`);
  }
  return res.blob();
}

export async function cancelCentralCaptureJob(jobId: string, ownerToken: string): Promise<void> {
  const res = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(jobId)}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  await parseJson(res);
}
