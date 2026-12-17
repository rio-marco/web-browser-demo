import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Camera, Globe, Loader2, RefreshCw, X } from 'lucide-react';
import { CaptureHistory } from './components/CaptureHistory';
import { ScreenshotPreview } from './components/ScreenshotPreview';
import {
  cancelCentralCaptureJob,
  createCentralCaptureJob,
  getCentralCaptureImage,
  getCentralCaptureJob,
  getCentralCaptureStatus,
} from './services/api';
import {
  clearCaptureHistory,
  createCaptureHistoryRecord,
  deleteCaptureHistoryEntry,
  getCaptureHistory,
  loadCaptureHistory,
  updateCaptureHistoryUrl,
  updateCaptureHistoryStatus,
} from './services/captureHistory';
import { deleteCaptureScreenshots, getCaptureScreenshot, saveCaptureScreenshot } from './services/screenshotStorage';
import type { CaptureHistoryEntry, CentralCaptureJob, CentralCaptureStatus, ScreenshotMeta, SavedScreenshotMeta } from './types';
import { validateHttpUrl } from './utils/url';

type CapturePhase = 'idle' | 'capturing' | 'refreshing' | 'result' | 'failed';
type CaptureOptions = {
  refreshing?: boolean;
  createHistoryRecord?: boolean;
  captureCurrentPage?: boolean;
};

const initialConnectionStatus: CentralCaptureStatus = {
  backendConnected: false,
  chromeConnected: false,
  queueLength: 0,
  processing: false,
};

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function createScreenshotMeta(
  captureId: string,
  screenshotUrl: string,
  width: number,
  height: number,
  capturedAt: string,
  finalUrl: string,
  sourceUrl: string,
  warnings: string[],
): ScreenshotMeta {
  return { captureId, screenshotUrl, width, height, capturedAt, finalUrl, sourceUrl, warnings };
}

export default function App() {
  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [screenshot, setScreenshot] = useState<ScreenshotMeta | null>(null);
  const [previousScreenshot, setPreviousScreenshot] = useState<ScreenshotMeta | null>(null);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState(loadCaptureHistory);
  const [connection, setConnection] = useState(initialConnectionStatus);
  const [job, setJob] = useState<CentralCaptureJob | null>(null);
  const ownerToken = useRef<string | null>(null);
  const activeJobId = useRef<string | null>(null);
  const captureInFlight = useRef(false);
  const selectionSequence = useRef(0);
  const isBusy = phase === 'capturing' || phase === 'refreshing';

  useEffect(() => {
    let active = true;
    const refreshStatus = async () => {
      try {
        const status = await getCentralCaptureStatus();
        if (active) setConnection(status);
      } catch {
        if (active) setConnection(initialConnectionStatus);
      }
    };
    void refreshStatus();
    const interval = window.setInterval(() => void refreshStatus(), 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => () => {
    if (screenshot?.screenshotUrl.startsWith('blob:')) URL.revokeObjectURL(screenshot.screenshotUrl);
  }, [screenshot]);

  useEffect(() => () => {
    if (previousScreenshot?.screenshotUrl.startsWith('blob:')) URL.revokeObjectURL(previousScreenshot.screenshotUrl);
  }, [previousScreenshot]);

  const runCapture = async (captureUrl: string, options: CaptureOptions = {}) => {
    if (captureInFlight.current) return;
    captureInFlight.current = true;
    setUrl(captureUrl);
    setError(null);
    setNotice(null);
    ownerToken.current = null;
    activeJobId.current = null;
    setJob(null);

    let entryId: string | null = null;
    if (options.createHistoryRecord !== false) {
      try {
        const result = createCaptureHistoryRecord(captureUrl);
        entryId = result.entry.id;
        setHistory(result.entries);
      } catch (historyError: unknown) {
        captureInFlight.current = false;
        setError(historyError instanceof Error ? `Could not save capture history: ${historyError.message}` : 'Could not save capture history.');
        return;
      }
    }

    setPhase(options.refreshing ? 'refreshing' : 'capturing');
    let captureJob: CentralCaptureJob | undefined;
    try {
      captureJob = await createCentralCaptureJob(
        captureUrl,
        options.captureCurrentPage ? 'CURRENT_PAGE' : 'REQUESTED_URL',
      );
      if (!captureJob.ownerToken) throw new Error('The server did not return this request’s private job access token.');
      ownerToken.current = captureJob.ownerToken;
      activeJobId.current = captureJob.jobId;
      setJob(captureJob);
      let latest = captureJob;
      while (latest.status === 'PENDING' || latest.status === 'PROCESSING') {
        await wait(800);
        latest = await getCentralCaptureJob(captureJob.jobId, captureJob.ownerToken);
        setJob(latest);
      }
      if (latest.status !== 'COMPLETED') {
        throw new Error(latest.error || 'The central capture request failed.');
      }

      const image = await getCentralCaptureImage(captureJob.jobId, captureJob.ownerToken);
      const screenshotUrl = URL.createObjectURL(image);
      const screenshotMeta = createScreenshotMeta(
        captureJob.jobId,
        screenshotUrl,
        latest.width || 0,
        latest.height || 0,
        latest.capturedAt || new Date().toISOString(),
        latest.finalUrl || captureUrl,
        latest.sourceUrl,
        latest.warnings,
      );
      setScreenshot(screenshotMeta);
      setPhase('result');
      if (options.captureCurrentPage && latest.finalUrl) setUrl(latest.finalUrl);

      let savedMeta: SavedScreenshotMeta | undefined;
      let persistenceWarning: string | null = null;
      if (entryId) {
        try {
          await saveCaptureScreenshot(entryId, image);
          savedMeta = {
            captureId: screenshotMeta.captureId,
            width: screenshotMeta.width,
            height: screenshotMeta.height,
            capturedAt: screenshotMeta.capturedAt,
            finalUrl: screenshotMeta.finalUrl,
            sourceUrl: screenshotMeta.sourceUrl,
            warnings: screenshotMeta.warnings,
          };
        } catch (storageError: unknown) {
          const isQuotaError = storageError instanceof Error && storageError.name === 'QuotaExceededError';
          persistenceWarning = isQuotaError
            ? 'Screenshot captured, but browser screenshot storage is full. Delete some history records or free browser storage and retry.'
            : storageError instanceof Error
              ? `Screenshot captured, but it could not be saved in browser storage: ${storageError.message}`
              : 'Screenshot captured, but it could not be saved in browser storage. Browser storage may be full.';
        }
        try {
          if (options.captureCurrentPage && latest.finalUrl) {
            setHistory(updateCaptureHistoryUrl(entryId, latest.finalUrl));
          }
          setHistory(updateCaptureHistoryStatus(entryId, 'success', savedMeta));
        } catch (historyError: unknown) {
          setError(historyError instanceof Error ? `Screenshot captured, but history could not be updated: ${historyError.message}` : 'Screenshot captured, but history could not be updated.');
          return;
        }
      }

      if (persistenceWarning) {
        setError(persistenceWarning);
      } else {
        setNotice(options.refreshing
          ? 'A new screenshot was captured by the central Chrome browser.'
          : 'Screenshot captured by the central Chrome browser.');
      }
    } catch (captureError: unknown) {
      setPhase(screenshot || previousScreenshot ? 'result' : 'failed');
      const captureMessage = captureError instanceof Error ? captureError.message : 'Central screenshot capture failed.';
      if (entryId) {
        try {
          setHistory(updateCaptureHistoryStatus(entryId, 'failed'));
          setError(captureMessage);
        } catch (historyError: unknown) {
          const historyMessage = historyError instanceof Error ? historyError.message : 'Capture history could not be updated.';
          setError(`${captureMessage} History update failed: ${historyMessage}`);
        }
      } else {
        setError(captureMessage);
      }
    } finally {
      ownerToken.current = null;
      activeJobId.current = null;
      captureInFlight.current = false;
    }
  };

  const handleCapture = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validated = validateHttpUrl(url);
    if (!validated.ok) {
      setError(validated.error);
      setNotice(null);
      return;
    }
    setSelectedHistoryId(null);
    setPreviousScreenshot(null);
    await runCapture(validated.value);
  };

  const handleRefresh = async () => {
    const validated = validateHttpUrl(url);
    if (validated.ok) {
      await runCapture(validated.value, {
        refreshing: true,
        createHistoryRecord: true,
        captureCurrentPage: true,
      });
    }
  };

  const handleSelectHistory = async (entry: CaptureHistoryEntry) => {
    if (captureInFlight.current) return;
    const sequence = ++selectionSequence.current;
    const capturePromise = runCapture(entry.url, { refreshing: true, createHistoryRecord: false });
    setUrl(entry.url);
    setSelectedHistoryId(entry.id);
    setPreviousScreenshot(null);
    setScreenshot(null);
    setError(null);
    setNotice(null);

    if (entry.screenshotId) {
      try {
        const savedImage = await getCaptureScreenshot(entry.screenshotId);
        if (sequence !== selectionSequence.current) return;
        if (savedImage) {
          const meta = entry.screenshot;
          setPreviousScreenshot(createScreenshotMeta(
            meta?.captureId || entry.id,
            URL.createObjectURL(savedImage),
            meta?.width || 0,
            meta?.height || 0,
            meta?.capturedAt || entry.lastAttemptedAt,
            meta?.finalUrl || entry.url,
            meta?.sourceUrl || entry.url,
            meta?.warnings || [],
          ));
        } else {
          setError('The screenshot for this history record is no longer available in browser storage.');
        }
      } catch (storageError: unknown) {
        if (sequence === selectionSequence.current) {
          setError(storageError instanceof Error ? `Could not load the saved screenshot: ${storageError.message}` : 'Could not load the saved screenshot.');
        }
      }
    }

    await capturePromise;
  };

  const handleCancel = async () => {
    if (!activeJobId.current || !ownerToken.current) return;
    try {
      await cancelCentralCaptureJob(activeJobId.current, ownerToken.current);
      setNotice('Cancellation requested. The central browser will stop safely.');
    } catch (cancelError: unknown) {
      setError(cancelError instanceof Error ? cancelError.message : 'Could not cancel this capture request.');
    }
  };

  const handleDeleteHistoryEntry = (entry: CaptureHistoryEntry) => {
    try {
      setHistory(deleteCaptureHistoryEntry(entry.id));
      if (entry.screenshotId) {
        void deleteCaptureScreenshots([entry.screenshotId]).catch((storageError: unknown) => {
          setError(storageError instanceof Error ? `History was deleted, but its saved screenshot could not be removed: ${storageError.message}` : 'History was deleted, but its saved screenshot could not be removed.');
        });
      }
      if (selectedHistoryId === entry.id) {
        selectionSequence.current += 1;
        setSelectedHistoryId(null);
        setPreviousScreenshot(null);
      }
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not delete history entry: ${historyError.message}` : 'Could not delete history entry.');
    }
  };

  const handleClearHistory = () => {
    if (!window.confirm('Clear all capture history? This cannot be undone.')) return;
    try {
      const screenshotIds = history.flatMap((entry) => entry.screenshotId ? [entry.screenshotId] : []);
      setHistory(clearCaptureHistory());
      void deleteCaptureScreenshots(screenshotIds).catch((storageError: unknown) => {
        setError(storageError instanceof Error ? `History was cleared, but saved screenshots could not be removed: ${storageError.message}` : 'History was cleared, but saved screenshots could not be removed.');
      });
      selectionSequence.current += 1;
      setSelectedHistoryId(null);
      setPreviousScreenshot(null);
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not clear history: ${historyError.message}` : 'Could not clear history.');
    }
  };

  const handleRefreshHistory = () => {
    try {
      setHistory(getCaptureHistory());
    } catch (historyError: unknown) {
      setError(historyError instanceof Error ? `Could not refresh capture history: ${historyError.message}` : 'Could not refresh capture history.');
    }
  };

  const selectedEntry = history.find((entry) => entry.id === selectedHistoryId);

  return (
    <div className="min-h-screen bg-[#f7f8fa] text-gray-900">
      <div className="mx-auto max-w-6xl px-4 py-8 md:py-10">
        <header className="mb-6">
          <div className="flex items-center gap-2">
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-gray-900 text-white">
              <Camera size={18} />
            </div>
            <div>
              <h1 className="text-2xl md:text-[28px] font-semibold tracking-tight text-gray-900">Central Website Screenshot Capture</h1>
              <p className="text-sm text-gray-500 mt-0.5">Public websites are captured in the central Chrome browser.</p>
            </div>
          </div>
        </header>

        <div className="mb-6 flex flex-wrap gap-3 text-xs" aria-live="polite">
          <ConnectionIndicator label="Central Capture Server" connected={connection.backendConnected} />
          <ConnectionIndicator label="Chrome Browser" connected={connection.chromeConnected} />
          <span className="rounded-full border border-gray-200 bg-white px-3 py-1.5 text-gray-600">
            Queue: {connection.queueLength}{connection.processing ? ' waiting (1 processing)' : ' waiting'}
          </span>
        </div>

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
                    maxLength={2048}
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    disabled={isBusy}
                    placeholder="https://www.example.com/path?query=value#section"
                    className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-9 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-400 disabled:bg-gray-50 disabled:text-gray-500"
                  />
                </div>
                <p className="mt-2 text-xs text-gray-500">Enter any public HTTP or HTTPS website URL. Private and local network destinations are rejected.</p>
                <button
                  type="submit"
                  disabled={isBusy}
                  className="mt-5 inline-flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isBusy ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}
                  {phase === 'refreshing' ? 'Refreshing...' : isBusy ? 'Capturing...' : 'Capture Screenshot'}
                </button>
                {isBusy && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="ml-2 inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <X size={15} />
                    Cancel
                  </button>
                )}
              </form>

              {isBusy && job && (
                <div className="mt-5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-800" role="status">
                  <div className="font-medium">{job.status}{job.status === 'PENDING' && job.queuePosition ? ` · queue position ${job.queuePosition}` : ''}</div>
                  <div className="mt-1 text-xs">{job.progress}</div>
                </div>
              )}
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
                The website URL is sent to the central server and captured by the central Chrome profile. The visitor’s browser and extensions are not used.
              </p>
            </div>
          </div>

          <div className="lg:col-span-7">
            {selectedHistoryId ? (
              <div className="space-y-4">
                <div className="bg-white border border-gray-200 rounded-xl shadow-card p-4 md:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">Comparing capture history</div>
                      <div className="mt-1 break-all text-sm text-gray-900">{selectedEntry?.url || url}</div>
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
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    {previousScreenshot
                      ? <ScreenshotPreview key={previousScreenshot.screenshotUrl} meta={previousScreenshot} title="Previous Capture" />
                      : (
                        <div className="flex min-h-[260px] items-center justify-center rounded-xl border border-gray-200 bg-white p-6 text-center">
                          <p className="text-sm text-gray-500">
                            {selectedEntry?.screenshotId ? 'Loading the saved screenshot...' : 'No saved screenshot is available for this history record.'}
                          </p>
                        </div>
                      )}
                  </div>
                  <div>
                    {screenshot
                      ? <ScreenshotPreview key={screenshot.screenshotUrl} meta={screenshot} title="Latest Capture" />
                      : (
                        <div className="flex min-h-[260px] items-center justify-center rounded-xl border border-gray-200 bg-white p-6 text-center">
                          {isBusy ? (
                            <div className="flex items-center gap-2 text-sm text-blue-700" role="status">
                              <Loader2 size={17} className="animate-spin" />
                              Requesting the latest screenshot from the central Chrome browser...
                            </div>
                          ) : (
                            <p className="text-sm text-gray-500">{error || 'The latest capture will appear here.'}</p>
                          )}
                        </div>
                      )}
                  </div>
                </div>
              </div>
            ) : !screenshot ? (
              <div className="bg-white border border-gray-200 rounded-xl shadow-card p-8 min-h-[420px] flex items-center justify-center">
                <div className="text-center max-w-sm">
                  <div className="mx-auto mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-500">
                    <ImagePlaceholder />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900">No screenshot yet</h3>
                  <p className="mt-2 text-sm text-gray-500">Enter any public HTTP or HTTPS website URL to queue a capture on the central PC.</p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="bg-white border border-gray-200 rounded-xl shadow-card p-4 md:p-5">
                  <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">Captured website</div>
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
                      Requesting a new capture from the central Chrome browser...
                    </div>
                  )}
                  {screenshot.warnings.length > 0 && (
                    <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      {screenshot.warnings.map((warning) => <div key={warning}>• {warning}</div>)}
                    </div>
                  )}
                </div>
                <ScreenshotPreview key={screenshot.screenshotUrl} meta={screenshot} title="Latest Capture" />
              </div>
            )}
          </div>
        </div>

        <CaptureHistory
          entries={history}
          selectedId={selectedHistoryId}
          disabled={isBusy}
          onSelect={(entry) => void handleSelectHistory(entry)}
          onUseUrl={setUrl}
          onDelete={handleDeleteHistoryEntry}
          onClear={handleClearHistory}
          onRefresh={handleRefreshHistory}
        />

        <footer className="mt-8 text-xs text-gray-400">
          Central capture accepts public HTTP and HTTPS website URLs. Screenshots are held temporarily in server memory and delivered only to the requesting browser.
        </footer>
      </div>
    </div>
  );
}

function ConnectionIndicator({ label, connected }: { label: string; connected: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-gray-700">
      <span className={`h-2 w-2 rounded-full ${connected ? 'bg-green-500' : 'bg-red-500'}`} />
      {label} {connected ? 'Connected' : 'Disconnected'}
    </span>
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
