import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import {
  createCaptureHistoryRecord,
  getCaptureHistory,
  recordCaptureAttempt,
  updateCaptureHistoryStatus,
} from './services/captureHistory';

const {
  getCentralCaptureStatusMock,
  createCentralCaptureJobMock,
  getCentralCaptureJobMock,
  getCentralCaptureImageMock,
  cancelCentralCaptureJobMock,
  captureChromeUrlMock,
  refreshChromeTabMock,
  screenshotStore,
  jobSources,
} = vi.hoisted(() => ({
  getCentralCaptureStatusMock: vi.fn(),
  createCentralCaptureJobMock: vi.fn(),
  getCentralCaptureJobMock: vi.fn(),
  getCentralCaptureImageMock: vi.fn(),
  cancelCentralCaptureJobMock: vi.fn(),
  captureChromeUrlMock: vi.fn(),
  refreshChromeTabMock: vi.fn(),
  screenshotStore: new Map<string, Blob>(),
  jobSources: new Map<string, string>(),
}));

vi.mock('./services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./services/api')>();
  return {
    ...actual,
    getCentralCaptureStatus: getCentralCaptureStatusMock,
    createCentralCaptureJob: createCentralCaptureJobMock,
    getCentralCaptureJob: getCentralCaptureJobMock,
    getCentralCaptureImage: getCentralCaptureImageMock,
    cancelCentralCaptureJob: cancelCentralCaptureJobMock,
    captureChromeUrl: captureChromeUrlMock,
    refreshChromeTab: refreshChromeTabMock,
  };
});

vi.mock('./services/screenshotStorage', () => ({
  saveCaptureScreenshot: vi.fn(async (id: string, blob: Blob) => { screenshotStore.set(id, blob); }),
  getCaptureScreenshot: vi.fn(async (id: string) => screenshotStore.get(id)),
  deleteCaptureScreenshots: vi.fn(async (ids: string[]) => { ids.forEach((id) => screenshotStore.delete(id)); }),
}));

const gmailUrl = 'https://mail.google.com/mail/u/0/#inbox/18c1abcdef123456';
let jobNumber = 0;
let blobNumber = 0;
const createObjectUrlMock = vi.fn();

beforeEach(() => {
  localStorage.clear();
  screenshotStore.clear();
  jobSources.clear();
  jobNumber = 0;
  blobNumber = 0;
  createObjectUrlMock.mockReset().mockImplementation(() => `blob:central-screenshot-${++blobNumber}`);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrlMock });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  getCentralCaptureStatusMock.mockReset().mockResolvedValue({
    backendConnected: true,
    chromeConnected: true,
    queueLength: 0,
    processing: false,
  });
  createCentralCaptureJobMock.mockReset().mockImplementation(async (sourceUrl: string) => {
    jobNumber += 1;
    jobSources.set(`central-job-${jobNumber}`, sourceUrl);
    return {
      jobId: `central-job-${jobNumber}`,
      ownerToken: `owner-token-${jobNumber}-long-enough-to-pass-server-validation`,
      status: 'PROCESSING',
      queuePosition: 0,
      progress: 'Capturing the website.',
      sourceUrl,
      warnings: [],
      createdAt: new Date().toISOString(),
    };
  });
  getCentralCaptureJobMock.mockReset().mockImplementation(async (jobId: string) => ({
    jobId,
    status: 'COMPLETED',
    queuePosition: 0,
    progress: 'Screenshot ready.',
    sourceUrl: jobSources.get(jobId) || gmailUrl,
    finalUrl: jobSources.get(jobId) || gmailUrl,
    width: 1280,
    height: 2400,
    capturedAt: '2026-01-01T00:00:00.000Z',
    warnings: [],
  }));
  getCentralCaptureImageMock.mockReset().mockImplementation(async () => new Blob([`fake-png-${jobNumber}`], { type: 'image/png' }));
  cancelCentralCaptureJobMock.mockReset().mockResolvedValue(undefined);
  captureChromeUrlMock.mockReset();
  refreshChromeTabMock.mockReset();
});

afterEach(() => {
  cleanup();
});

function seedSavedHistory(url = gmailUrl) {
  const { entry } = createCaptureHistoryRecord(url, '2026-02-01T10:00:00.000Z');
  const screenshot = {
    captureId: `saved-${entry.id}`,
    width: 1280,
    height: 2400,
    capturedAt: entry.lastAttemptedAt,
    finalUrl: url,
    sourceUrl: url,
    warnings: [],
  };
  updateCaptureHistoryStatus(entry.id, 'success', screenshot);
  screenshotStore.set(entry.id, new Blob(['previous-image'], { type: 'image/png' }));
  return getCaptureHistory()[0];
}

describe('centralized screenshot UI', () => {
  it('shows both central connection statuses', async () => {
    render(<App />);
    expect(await screen.findByText('Central Capture Server Connected')).toBeInTheDocument();
    expect(screen.getByText('Chrome Browser Connected')).toBeInTheDocument();
  });

  it('submits a remote job and displays the returned screenshot without calling the visitor extension', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByText('Screenshot captured by the central Chrome browser.', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(createCentralCaptureJobMock).toHaveBeenCalledWith(gmailUrl, 'REQUESTED_URL');
    expect(getCentralCaptureImageMock).toHaveBeenCalledWith(
      'central-job-1',
      'owner-token-1-long-enough-to-pass-server-validation',
    );
    expect(screen.getByRole('img', { name: `Latest Capture screenshot of ${gmailUrl}` })).toHaveAttribute('src', 'blob:central-screenshot-1');
    expect(captureChromeUrlMock).not.toHaveBeenCalled();
    expect(refreshChromeTabMock).not.toHaveBeenCalled();
  });

  it('shows queue position and progress while waiting for the central capture', async () => {
    createCentralCaptureJobMock.mockImplementationOnce(async () => ({
      jobId: 'queued-job',
      ownerToken: 'queued-owner-token-long-enough-to-pass-server-validation',
      status: 'PENDING',
      queuePosition: 2,
      progress: 'Waiting for the central Chrome browser.',
      sourceUrl: gmailUrl,
      warnings: [],
      createdAt: new Date().toISOString(),
    }));
    getCentralCaptureJobMock
      .mockResolvedValueOnce({
        jobId: 'queued-job',
        status: 'PENDING',
        queuePosition: 2,
        progress: 'Waiting for the central browser.',
        sourceUrl: gmailUrl,
        warnings: [],
      })
      .mockResolvedValueOnce({
        jobId: 'queued-job',
        status: 'COMPLETED',
        queuePosition: 0,
        progress: 'Screenshot ready.',
        sourceUrl: gmailUrl,
        finalUrl: gmailUrl,
        width: 1280,
        height: 2400,
        capturedAt: new Date().toISOString(),
        warnings: [],
      });

    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByText('PENDING · queue position 2')).toBeInTheDocument();
    expect(await screen.findByText('Screenshot captured by the central Chrome browser.', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('reports server disconnection and displays remote capture failures', async () => {
    getCentralCaptureStatusMock.mockRejectedValue(new Error('Backend is offline.'));
    getCentralCaptureJobMock.mockResolvedValue({
      jobId: 'failed-job',
      status: 'FAILED',
      queuePosition: 0,
      progress: 'Capture failed.',
      error: 'Login is required on this website in the central Chrome profile. Sign in there and retry.',
      sourceUrl: gmailUrl,
      warnings: [],
    });
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByText('Central Capture Server Disconnected')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Login is required on this website in the central Chrome profile.');
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(getCentralCaptureImageMock).not.toHaveBeenCalled();
  });

  it('cancels the owned request while it is processing', async () => {
    getCentralCaptureJobMock.mockResolvedValue({
      jobId: 'active-job',
      status: 'FAILED',
      queuePosition: 0,
      progress: 'Capture request was cancelled.',
      error: 'Capture request was cancelled.',
      errorCode: 'CANCELLED',
      sourceUrl: gmailUrl,
      warnings: [],
    });
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(cancelCentralCaptureJobMock).toHaveBeenCalledWith(
      'central-job-1',
      'owner-token-1-long-enough-to-pass-server-validation',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Capture request was cancelled.');
  });

  it('creates a new independent history record for each Refresh', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured by the central Chrome browser.');
    const original = getCaptureHistory()[0];
    const liveMessageUrl = 'https://mail.google.com/mail/u/0/#inbox/message-id';
    getCentralCaptureJobMock.mockImplementationOnce(async (jobId: string) => ({
      jobId,
      status: 'COMPLETED',
      queuePosition: 0,
      progress: 'Screenshot ready.',
      sourceUrl: gmailUrl,
      finalUrl: liveMessageUrl,
      width: 1280,
      height: 2400,
      capturedAt: new Date().toISOString(),
      warnings: [],
    }));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('A new screenshot was captured by the central Chrome browser.');
    const second = getCaptureHistory()[0];

    expect(createCentralCaptureJobMock).toHaveBeenCalledTimes(2);
    expect(createCentralCaptureJobMock).toHaveBeenNthCalledWith(2, gmailUrl, 'CURRENT_PAGE');
    expect(getCaptureHistory()).toHaveLength(2);
    expect(second.id).not.toBe(original.id);
    expect(second.url).toBe(liveMessageUrl);
    expect(screen.getByLabelText('Website URL')).toHaveValue(liveMessageUrl);
    expect(second.captureCount).toBe(1);
    expect(getCaptureHistory().find((entry) => entry.id === original.id)).toMatchObject({
      status: 'success',
      captureCount: 1,
      screenshotId: original.id,
    });

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('A new screenshot was captured by the central Chrome browser.');
    const entries = getCaptureHistory();
    expect(entries).toHaveLength(3);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(3);
    expect(entries.every((entry) => entry.status === 'success' && entry.screenshotId === entry.id)).toBe(true);
    expect(screenshotStore.size).toBe(3);
  });

  it('restores a selected history URL, shows its saved image, and automatically captures without adding history', async () => {
    const savedEntry = seedSavedHistory();
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: `Select ${new URL(gmailUrl).hostname} capture` }));

    expect(screen.getByLabelText('Website URL')).toHaveValue(gmailUrl);
    expect(await screen.findByRole('img', { name: `Previous Capture screenshot of ${gmailUrl}` })).toHaveAttribute('src', 'blob:central-screenshot-1');
    expect(createCentralCaptureJobMock).toHaveBeenCalledTimes(1);
    expect(createCentralCaptureJobMock).toHaveBeenCalledWith(gmailUrl, 'REQUESTED_URL');
    expect(await screen.findByRole('img', { name: `Latest Capture screenshot of ${gmailUrl}` })).toBeInTheDocument();
    expect(getCaptureHistory()).toHaveLength(1);
    expect(getCaptureHistory()[0].id).toBe(savedEntry.id);
  });

  it('keeps the previous image visible while the automatic latest capture is loading', async () => {
    seedSavedHistory();
    let finishCapture: ((value: { jobId: string; status: string; queuePosition: number; progress: string; sourceUrl: string; warnings: string[] }) => void) | undefined;
    createCentralCaptureJobMock.mockResolvedValueOnce({
      jobId: 'pending-latest',
      ownerToken: 'pending-owner-token-long-enough-to-pass-server-validation',
      status: 'PROCESSING',
      queuePosition: 0,
      progress: 'Capturing',
      sourceUrl: gmailUrl,
      warnings: [],
      createdAt: new Date().toISOString(),
    });
    getCentralCaptureJobMock.mockImplementationOnce(() => new Promise((resolve) => { finishCapture = resolve; }));
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: `Select ${new URL(gmailUrl).hostname} capture` }));

    expect(await screen.findByRole('img', { name: `Previous Capture screenshot of ${gmailUrl}` })).toBeInTheDocument();
    expect(await screen.findByText(/Requesting the latest screenshot/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: `Latest Capture screenshot of ${gmailUrl}` })).not.toBeInTheDocument();

    await waitFor(() => expect(finishCapture).toBeDefined());
    finishCapture?.({
      jobId: 'pending-latest',
      status: 'FAILED',
      queuePosition: 0,
      progress: 'Capture failed',
      sourceUrl: gmailUrl,
      warnings: [],
    });
    expect(await screen.findAllByText('The central capture request failed.')).toHaveLength(2);
  });

  it('keeps the previous image visible and reports an error when the automatic capture fails', async () => {
    seedSavedHistory();
    getCentralCaptureJobMock.mockResolvedValueOnce({
      jobId: 'failed-latest',
      status: 'FAILED',
      queuePosition: 0,
      progress: 'Capture failed.',
      error: 'Central browser is offline.',
      sourceUrl: gmailUrl,
      warnings: [],
    });
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: `Select ${new URL(gmailUrl).hostname} capture` }));

    expect(await screen.findByRole('img', { name: `Previous Capture screenshot of ${gmailUrl}` })).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Central browser is offline.');
    expect(screen.getByRole('img', { name: `Previous Capture screenshot of ${gmailUrl}` })).toBeInTheDocument();
    expect(screen.getAllByText('Central browser is offline.')).toHaveLength(2);
  });

  it('opens either comparison image in a zoomable modal and closes it with Escape', async () => {
    seedSavedHistory();
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: `Select ${new URL(gmailUrl).hostname} capture` }));
    await screen.findByRole('img', { name: `Latest Capture screenshot of ${gmailUrl}` });

    await user.click(screen.getByRole('button', { name: 'Open Previous Capture in zoom view' }));
    expect(screen.getByRole('dialog', { name: 'Previous Capture zoom view' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Zoom in modal image' }));
    expect(screen.getByText('125%')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open Latest Capture in zoom view' }));
    expect(screen.getByRole('dialog', { name: 'Latest Capture zoom view' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('loads the selected record own image when switching between history records', async () => {
    const first = seedSavedHistory(gmailUrl);
    const second = seedSavedHistory('https://mail.google.com/mail/u/0/#inbox/another-message');
    render(<App />);
    const user = userEvent.setup();

    await user.click(screen.getAllByRole('button', { name: `Select ${new URL(second.url).hostname} capture` })[0]);
    await waitFor(() => expect(screen.getByRole('img', { name: `Previous Capture screenshot of ${second.url}` })).toHaveAttribute('src', 'blob:central-screenshot-1'));
    await screen.findByRole('img', { name: `Latest Capture screenshot of ${second.url}` });
    await user.click(screen.getAllByRole('button', { name: `Select ${new URL(first.url).hostname} capture` })[1]);
    await waitFor(() => expect(screen.getByRole('img', { name: `Previous Capture screenshot of ${first.url}` })).toHaveAttribute('src', 'blob:central-screenshot-3'));
  });

  it('does not repeat the automatic capture when React re-renders', async () => {
    seedSavedHistory();
    const { rerender } = render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: `Select ${new URL(gmailUrl).hostname} capture` }));
    await screen.findByRole('img', { name: `Latest Capture screenshot of ${gmailUrl}` });
    rerender(<App />);
    expect(createCentralCaptureJobMock).toHaveBeenCalledTimes(1);
    expect(createCentralCaptureJobMock).toHaveBeenCalledWith(gmailUrl, 'REQUESTED_URL');
  });

  it('keeps capture history in this requesting browser and allows reusing a URL', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured by the central Chrome browser.');
    unmount();

    render(<App />);
    expect(screen.getByText(gmailUrl)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Website URL'));
    await user.click(screen.getByRole('button', { name: 'Use URL' }));
    expect(screen.getByLabelText('Website URL')).toHaveValue(gmailUrl);
  });

  it('refreshes and clears history without requesting a screenshot', async () => {
    render(<App />);
    recordCaptureAttempt(gmailUrl, '2026-02-01T10:00:00.000Z');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Refresh history' }));
    expect(screen.getByText(gmailUrl)).toBeInTheDocument();
    expect(createCentralCaptureJobMock).not.toHaveBeenCalled();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.getByText('No capture history yet')).toBeInTheDocument();
  });
});
