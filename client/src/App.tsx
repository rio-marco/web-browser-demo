import { useState, type FormEvent } from 'react';
import { AlertTriangle, Camera, Globe, Loader2, RefreshCw } from 'lucide-react';
import { CaptureHistory } from './components/CaptureHistory';
import { ScreenshotPreview } from './components/ScreenshotPreview';
import { captureChromeUrl, refreshChromeTab } from './services/api';
import {
  clearCaptureHistory,
  deleteCaptureHistoryEntry,
  getCaptureHistory,
  loadCaptureHistory,
  recordCaptureAttempt,
  updateCaptureHistoryStatus,
} from './services/captureHistory';
import type { ChromeCaptureResult, ScreenshotMeta } from './types';
import { validateHttpUrl } from './utils/url';

type CapturePhase = 'idle' | 'capturing' | 'refreshing' | 'result' | 'failed';

function toScreenshotMeta(result: ChromeCaptureResult): ScreenshotMeta {
  return {
    captureId: `chrome-tab-${result.tabId}`,
    screenshotUrl: result.dataUrl,
    width: result.width,
    height: result.height,
    capturedAt: result.capturedAt,
    finalUrl: result.finalUrl,
    sourceUrl: result.sourceUrl,
    warnings: result.warnings,
  };
}

export default function App() {
  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [screenshot, setScreenshot] = useState<ScreenshotMeta | null>(null);
  const [screenshotTabId, setScreenshotTabId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState(loadCaptureHistory);
  const isBusy = phase === 'capturing' || phase === 'refreshing';

  const handleCapture = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validated = validateHttpUrl(url);
    if (!validated.ok) {
      setError(validated.error);
      setNotice(null);
      return;
    }

    setUrl(validated.value);
    setError(null);
    setNotice(null);
    try {
      setHistory(recordCaptureAttempt(validated.value));
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not save capture history: ${historyError.message}` : 'Could not save capture history.');
      return;
    }
    setPhase('capturing');
    try {
      const result = await captureChromeUrl(validated.value);
      setScreenshot(toScreenshotMeta(result));
      setScreenshotTabId(result.tabId);
      setPhase('result');
      try {
        setHistory(updateCaptureHistoryStatus(validated.value, 'success'));
        setNotice('Screenshot captured from the matching existing Chrome tab.');
      } catch (historyError: unknown) {
        setError(historyError instanceof Error ? `Screenshot captured, but history could not be updated: ${historyError.message}` : 'Screenshot captured, but history could not be updated.');
      }
    } catch (captureError: unknown) {
      setPhase(screenshot ? 'result' : 'failed');
      const captureMessage = captureError instanceof Error ? captureError.message : 'Chrome tab capture failed.';
      try {
        setHistory(updateCaptureHistoryStatus(validated.value, 'failed'));
        setError(captureMessage);
      } catch (historyError: unknown) {
        const historyMessage = historyError instanceof Error ? historyError.message : 'Capture history could not be updated.';
        setError(`${captureMessage} History update failed: ${historyMessage}`);
      }
    }
  };

  const handleRefresh = async () => {
    if (screenshotTabId === null) return;
    setError(null);
    setNotice(null);
    setPhase('refreshing');
    try {
      const result = await refreshChromeTab(screenshotTabId);
      setScreenshot(toScreenshotMeta(result));
      setPhase('result');
      setNotice('Screenshot updated from the currently loaded page.');
    } catch (refreshError: unknown) {
      setPhase('result');
      setError(refreshError instanceof Error ? refreshError.message : 'Screenshot refresh failed.');
    }
  };

  const handleDeleteHistoryEntry = (historyUrl: string) => {
    try {
      setHistory(deleteCaptureHistoryEntry(historyUrl));
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not delete history entry: ${historyError.message}` : 'Could not delete history entry.');
    }
  };

  const handleClearHistory = () => {
    if (!window.confirm('Clear all capture history? This cannot be undone.')) return;
    try {
      setHistory(clearCaptureHistory());
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not clear capture history: ${historyError.message}` : 'Could not clear capture history.');
    }
  };

  const handleRefreshHistory = () => {
    try {
      setHistory(getCaptureHistory());
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not refresh capture history: ${historyError.message}` : 'Could not refresh capture history.');
    }
  };

  return (
    <div className="min-h-screen bg-[#f7f8fa] text-gray-900">
      <div className="mx-auto max-w-6xl px-4 py-8 md:py-10">
        <header className="mb-6">
          <div className="flex items-center gap-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-gray-900 text-white">
              <Camera size={18} />
            </div>
            <div>
              <h1 className="text-2xl md:text-[28px] font-semibold tracking-tight text-gray-900">Website Screenshot Capture</h1>
              <p className="text-sm text-gray-500 mt-0.5">Capture a full-page screenshot from a webpage already open in Chrome.</p>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5">
            <div className="bg-white border border-gray-200 rounded-xl shadow-card p-5 md:p-6">
              <form onSubmit={handleCapture}>
                <label className="block text-sm font-medium text-gray-800 mb-2" htmlFor="url-input">Website URL</label>
                <div className="relative">
                  <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-gray-400"><Globe size={16} /></span>
                  <input
                    id="url-input"
                    type="url"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    disabled={isBusy}
                    placeholder="https://example.com"
                    className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-9 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-400 disabled:bg-gray-50 disabled:text-gray-500"
                  />
                </div>
                <p className="mt-2 text-xs text-gray-500">Open this URL in the current Chrome window first. Capture uses that tab and its existing sign-in state.</p>
                <button
                  type="submit"
                  disabled={isBusy}
                  className="mt-5 inline-flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {phase === 'capturing' ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}
                  {phase === 'capturing' ? 'Capturing...' : 'Capture Screenshot'}
                </button>
              </form>

              {error && (
                <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700 flex items-start gap-2" role="alert">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              {notice && !error && (
                <div className="mt-5 rounded-lg border border-green-200 bg-green-50 px-3 py-2.5 text-sm text-green-800" role="status">{notice}</div>
              )}
              <p className="mt-5 text-xs text-gray-500 leading-relaxed">
                The extension does not create tabs, navigate to the submitted URL, copy cookies, or open a separate Google login page.
              </p>
            </div>
          </div>

          <div className="lg:col-span-7">
            {!screenshot ? (
              <div className="bg-white border border-gray-200 rounded-xl shadow-card p-8 min-h-[420px] flex items-center justify-center">
                <div className="text-center max-w-sm">
                  <div className="mx-auto mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-500">
                    <ImagePlaceholder />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900">No screenshot yet</h3>
                  <p className="mt-2 text-sm text-gray-500">Enter a URL that is already open in Chrome, then capture its full page.</p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="bg-white border border-gray-200 rounded-xl shadow-card p-4 md:p-5">
                  <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">Captured page</div>
                      <div className="mt-1 text-sm text-gray-900 break-all">{screenshot.finalUrl || screenshot.sourceUrl}</div>
                      <div className="mt-1 text-xs text-gray-500">Last captured: {new Date(screenshot.capturedAt).toLocaleString()}</div>
                    </div>
                    <button
                      type="button"
                      onClick={handleRefresh}
                      disabled={isBusy}
                      className="inline-flex items-center gap-2 self-start rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                    >
                      <RefreshCw size={15} className={phase === 'refreshing' ? 'animate-spin' : ''} />
                      {phase === 'refreshing' ? 'Refreshing...' : 'Refresh'}
                    </button>
                  </div>
                  {phase === 'refreshing' && (
                    <div className="mt-3 text-xs text-blue-700 flex items-center gap-2">
                      <Loader2 size={13} className="animate-spin" />
                      Capturing the latest content in the same Chrome tab without reloading it...
                    </div>
                  )}
                  {screenshot.warnings.length > 0 && (
                    <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      {screenshot.warnings.map((warning) => <div key={warning}>• {warning}</div>)}
                    </div>
                  )}
                </div>
                <ScreenshotPreview key={screenshot.screenshotUrl} meta={screenshot} />
              </div>
            )}
          </div>
        </div>

        <CaptureHistory
          entries={history}
          onUseUrl={setUrl}
          onDelete={handleDeleteHistoryEntry}
          onClear={handleClearHistory}
          onRefresh={handleRefreshHistory}
        />

        <footer className="mt-8 text-xs text-gray-400">
          Screenshots are captured from the existing Chrome tab using the Chrome DevTools Protocol. Use only on pages you are authorized to access.
        </footer>
      </div>
    </div>
  );
}

function ImagePlaceholder() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="M21 15l-5-5L5 21" />
    </svg>
  );
}
