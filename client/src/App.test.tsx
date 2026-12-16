import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { recordCaptureAttempt } from './services/captureHistory';

const {
  captureChromeUrlMock,
  refreshChromeTabMock,
  prepareCaptureMock,
  captureScreenshotMock,
  openLoginMock,
} = vi.hoisted(() => ({
  captureChromeUrlMock: vi.fn(),
  refreshChromeTabMock: vi.fn(),
  prepareCaptureMock: vi.fn(),
  captureScreenshotMock: vi.fn(),
  openLoginMock: vi.fn(),
}));

vi.mock('./services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./services/api')>();
  return {
    ...actual,
    captureChromeUrl: captureChromeUrlMock,
    refreshChromeTab: refreshChromeTabMock,
    prepareCapture: prepareCaptureMock,
    captureScreenshot: captureScreenshotMock,
    openLogin: openLoginMock,
  };
});

const gmailUrl = 'https://mail.google.com/mail/u/0/#inbox';
const screenshotResult = {
  tabId: 17,
  dataUrl: 'data:image/png;base64,ZmFrZQ==',
  width: 1280,
  height: 2400,
  sourceUrl: gmailUrl,
  finalUrl: gmailUrl,
  capturedAt: '2026-01-01T00:00:00.000Z',
  warnings: [],
};

beforeEach(() => {
  localStorage.clear();
  captureChromeUrlMock.mockReset().mockResolvedValue(screenshotResult);
  refreshChromeTabMock.mockReset().mockResolvedValue(screenshotResult);
  prepareCaptureMock.mockReset();
  captureScreenshotMock.mockReset();
  openLoginMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('Chrome screenshot capture UI', () => {
  it('submits the URL through the extension and never invokes the Playwright API', async () => {
    render(<App />);
    const user = userEvent.setup();
    const urlInput = screen.getByLabelText('Website URL');
    await user.clear(urlInput);
    await user.type(urlInput, gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByText('Screenshot captured from the matching existing Chrome tab.')).toBeInTheDocument();
    expect(captureChromeUrlMock).toHaveBeenCalledWith(gmailUrl);
    expect(prepareCaptureMock).not.toHaveBeenCalled();
    expect(captureScreenshotMock).not.toHaveBeenCalled();
    expect(openLoginMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Playwright fallback' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Existing Chrome tab' })).not.toBeInTheDocument();
  });

  it('refreshes the same existing tab without submitting or navigating to the URL again', async () => {
    render(<App />);
    const user = userEvent.setup();
    const urlInput = screen.getByLabelText('Website URL');
    await user.clear(urlInput);
    await user.type(urlInput, gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByRole('img', { name: `Full page screenshot of ${gmailUrl}` });

    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('Screenshot updated from the currently loaded page.')).toBeInTheDocument();
    expect(refreshChromeTabMock).toHaveBeenCalledWith(17);
    expect(captureChromeUrlMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('1 attempt')).toBeInTheDocument();
    expect(prepareCaptureMock).not.toHaveBeenCalled();
  });

  it('lets a history item populate the URL input without starting a capture', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await user.clear(screen.getByLabelText('Website URL'));
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured from the matching existing Chrome tab.');
    unmount();

    render(<App />);
    await user.clear(screen.getByLabelText('Website URL'));
    await user.click(screen.getByRole('button', { name: 'Use URL' }));

    expect(screen.getByLabelText('Website URL')).toHaveValue(gmailUrl);
    expect(captureChromeUrlMock).toHaveBeenCalledTimes(1);
  });

  it('keeps history after remounting and deletes an individual item', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await user.clear(screen.getByLabelText('Website URL'));
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured from the matching existing Chrome tab.');
    unmount();

    render(<App />);
    expect(screen.getByText(gmailUrl)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete mail.google.com from history' }));

    expect(screen.getByText('No capture history yet')).toBeInTheDocument();
  });

  it('reloads history from localStorage without starting a screenshot capture', async () => {
    render(<App />);
    recordCaptureAttempt('https://refreshed.example', '2026-02-01T10:00:00.000Z');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh history' }));

    expect(screen.getByText('refreshed.example')).toBeInTheDocument();
    expect(captureChromeUrlMock).not.toHaveBeenCalled();
    expect(refreshChromeTabMock).not.toHaveBeenCalled();
  });

  it('asks for confirmation before clearing all history', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    await screen.findByText('Screenshot captured from the matching existing Chrome tab.');

    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByText('example.com')).toBeInTheDocument();

    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.getByText('No capture history yet')).toBeInTheDocument();
    confirm.mockRestore();
  });

  it('preserves the previous screenshot and reports an error when refresh fails', async () => {
    refreshChromeTabMock.mockRejectedValue(new Error('CDP capture failed.'));
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));
    const image = await screen.findByRole('img', { name: `Full page screenshot of ${gmailUrl}` });
    const previousSrc = image.getAttribute('src');

    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('CDP capture failed.');
    expect(screen.getByRole('img', { name: `Full page screenshot of ${gmailUrl}` })).toHaveAttribute('src', previousSrc);
  });

  it('displays the signed-out Gmail message without opening another login flow', async () => {
    captureChromeUrlMock.mockRejectedValue(new Error('Gmail is signed out in the existing Chrome tab. Sign in using that tab, then capture again.'));
    render(<App />);
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText('Website URL'));
    await user.type(screen.getByLabelText('Website URL'), gmailUrl);
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Gmail is signed out in the existing Chrome tab.');
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(openLoginMock).not.toHaveBeenCalled();
  });

  it('explains that the URL must already be open when the extension cannot find a tab', async () => {
    captureChromeUrlMock.mockRejectedValue(new Error('This URL is not open in a tab in the current Chrome window.'));
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Capture Screenshot' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('not open in a tab in the current Chrome window');
    expect(captureChromeUrlMock).toHaveBeenCalledWith('https://example.com/');
  });
});
