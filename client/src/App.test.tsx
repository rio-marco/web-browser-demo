import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { recordCaptureAttempt } from './services/captureHistory';

const {
  getCentralCaptureStatusMock,
  createCentralCaptureJobMock,
  getCentralCaptureJobMock,
  getCentralCaptureImageMock,
  cancelCentralCaptureJobMock,
  captureChromeUrlMock,
  refreshChromeTabMock,
} = vi.hoisted(() => ({
  getCentralCaptureStatusMock: vi.fn(),
  createCentralCaptureJobMock: vi.fn(),
  getCentralCaptureJobMock: vi.fn(),
  getCentralCaptureImageMock: vi.fn(),
  cancelCentralCaptureJobMock: vi.fn(),
  captureChromeUrlMock: vi.fn(),
  refreshChromeTabMock: vi.fn(),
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

const gmailUrl = 'https://mail.google.com/mail/u/0/#inbox/18c1abcdef123456';
let jobNumber = 0;
let blobNumber = 0;
const createObjectUrlMock = vi.fn();

beforeEach(() => {
  localStorage.clear();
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
    return {
      jobId: `central-job-${jobNumber}`,
      ownerToken: `owner-token-${jobNumber}-long-enough-to-pass-server-validation`,
      status: 'PROCESSING',
      queuePosition: 0,
      progress: 'Capturing the approved message.',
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
    sourceUrl: gmailUrl,
    finalUrl: gmailUrl,
    width: 1280,
    height: 2400,
    capturedAt: '2026-01-01T00:00:00.000Z',
    warnings: [],
  }));
  getCentralCaptureImageMock.mockReset().mockResolvedValue(new Blob(['fake-png'], { type: 'image/png' }));
  cancelCentralCaptureJobMock.mockReset().mockResolvedValue(undefined);
  captureChromeUrlMock.mockReset();
  refreshChromeTabMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('centralized screenshot UI', () => {
  it('shows both central connection statuses', async () => {
    render(<App />);
    expect(await screen.findByText('Central Capture Server Connected')).toBeInTheDocument();
    expect(screen.getByText('Chrome Browser Connected')).toBeInTheDocument();
  });

  it('submits a remote job and displays the returned screenshot without calling the visitor extension', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Approved Gmail message URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByText('Screenshot captured by the central Chrome browser.', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(createCentralCaptureJobMock).toHaveBeenCalledWith(gmailUrl);
    expect(getCentralCaptureImageMock).toHaveBeenCalledWith(
      'central-job-1',
      'owner-token-1-long-enough-to-pass-server-validation',
    );
    expect(screen.getByRole('img', { name: `Full page screenshot of ${gmailUrl}` })).toHaveAttribute('src', 'blob:central-screenshot-1');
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
    await user.type(screen.getByLabelText('Approved Gmail message URL'), gmailUrl);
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
      error: 'Gmail is signed out in the central Chrome profile. Sign in there and retry.',
      sourceUrl: gmailUrl,
      warnings: [],
    });
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Approved Gmail message URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByText('Central Capture Server Disconnected')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Gmail is signed out in the central Chrome profile.');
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
    await user.type(screen.getByLabelText('Approved Gmail message URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(cancelCentralCaptureJobMock).toHaveBeenCalledWith(
      'central-job-1',
      'owner-token-1-long-enough-to-pass-server-validation',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Capture request was cancelled.');
  });

  it('refreshes by submitting another central job for the same approved URL', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Approved Gmail message URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured by the central Chrome browser.');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('A new screenshot was captured by the central Chrome browser.')).toBeInTheDocument();
    expect(createCentralCaptureJobMock).toHaveBeenCalledTimes(2);
    expect(createCentralCaptureJobMock).toHaveBeenNthCalledWith(2, gmailUrl);
    expect(screen.getByText('2 attempts')).toBeInTheDocument();
  });

  it('keeps capture history in this requesting browser and allows reusing a URL', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await user.type(screen.getByLabelText('Approved Gmail message URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured by the central Chrome browser.');
    unmount();

    render(<App />);
    expect(screen.getByText(gmailUrl)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Approved Gmail message URL'));
    await user.click(screen.getByRole('button', { name: 'Use URL' }));
    expect(screen.getByLabelText('Approved Gmail message URL')).toHaveValue(gmailUrl);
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
