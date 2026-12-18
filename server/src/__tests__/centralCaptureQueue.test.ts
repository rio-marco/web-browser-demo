import { config } from '../config/env.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelCentralCaptureJob,
  clearCentralCaptureJobsForTests,
  createCentralCaptureJob,
  getCentralCaptureImage,
  getCentralCaptureJob,
  getCentralCaptureStatus,
  receiveExtensionAcknowledgement,
  receiveExtensionProgress,
  receiveExtensionResult,
  setExtensionConnection,
} from '../services/centralCaptureQueue.js';

const firstUrl = 'https://mail.google.com/mail/u/0/#inbox';
const secondUrl = 'https://www.example.com/path?q=1#section';

function completeJob(jobId: string, url: string) {
  receiveExtensionResult({
    jobId,
    result: {
      dataUrl: 'data:image/png;base64,cG5n',
      width: 1280,
      height: 900,
      finalUrl: url,
      capturedAt: new Date().toISOString(),
      warnings: [],
    },
  });
}

afterEach(() => {
  clearCentralCaptureJobsForTests();
  vi.useRealTimers();
});

describe('central capture queue', () => {
  it('starts a fresh execution timeout when a queued job is dispatched', async () => {
    vi.useFakeTimers();

    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));

    const first = createCentralCaptureJob(firstUrl);

    await vi.advanceTimersByTimeAsync(60000);

    const second = createCentralCaptureJob(secondUrl);

    expect(second.status).toBe('PENDING');

    // First job reaches its execution timeout.
    await vi.advanceTimersByTimeAsync(60000);

    expect(getCentralCaptureJob(first.jobId, first.ownerToken).status).toBe('FAILED');
    expect(getCentralCaptureJob(second.jobId, second.ownerToken).status).toBe('PROCESSING');

    // Second job receives a fresh 120-second execution window.
    await vi.advanceTimersByTimeAsync(119999);

    expect(getCentralCaptureJob(second.jobId, second.ownerToken).status).toBe('PROCESSING');

    await vi.advanceTimersByTimeAsync(1);

    expect(getCentralCaptureJob(second.jobId, second.ownerToken).status).toBe('FAILED');
    expect(getCentralCaptureJob(second.jobId, second.ownerToken).errorCode)
      .toBe('EXTENSION_REQUEST_NOT_RECEIVED');

    expect(sent.filter((message) => message.type === 'CAPTURE_JOB')).toHaveLength(2);
  });

  it('queues jobs serially and reports each request’s queue position and progress', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const first = createCentralCaptureJob(firstUrl);
    const second = createCentralCaptureJob(secondUrl);

    expect(first.status).toBe('PROCESSING');
    expect(second.status).toBe('PENDING');
    expect(second.queuePosition).toBe(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      captureRequestId: first.captureRequestId,
      jobId: first.jobId,
    });

    receiveExtensionProgress(first.jobId, 'Loading approved message');
    expect(getCentralCaptureJob(first.jobId, first.ownerToken).progress).toBe('Loading approved message');
    completeJob(first.jobId, firstUrl);

    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ type: 'CAPTURE_JOB', jobId: second.jobId });
    expect(getCentralCaptureJob(first.jobId, first.ownerToken).status).toBe('COMPLETED');
  });

  it('prevents duplicate active captures while issuing separate owner tokens', () => {
    setExtensionConnection(() => {});
    const first = createCentralCaptureJob(firstUrl);
    const duplicate = createCentralCaptureJob(firstUrl);

    expect(duplicate.jobId).toBe(first.jobId);
    expect(duplicate.ownerToken).not.toBe(first.ownerToken);
    expect(getCentralCaptureJob(first.jobId, duplicate.ownerToken).status).toBe('PROCESSING');
  });

  it('keeps requested-route captures separate from current-page refresh jobs', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const requested = createCentralCaptureJob(firstUrl, 'REQUESTED_URL');
    const refresh = createCentralCaptureJob(firstUrl, 'CURRENT_PAGE');

    expect(refresh.jobId).not.toBe(requested.jobId);
    expect(sent[0]).toMatchObject({ url: firstUrl, captureMode: 'REQUESTED_URL' });
    completeJob(requested.jobId, firstUrl);
    expect(sent[1]).toMatchObject({ url: firstUrl, captureMode: 'CURRENT_PAGE' });
  });

  it('isolates status and screenshot delivery by per-request owner capability', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl);
    completeJob(job.jobId, firstUrl);

    expect(() => getCentralCaptureJob(job.jobId, 'wrong-owner-token')).toThrow(/not found or access denied/);
    expect(() => getCentralCaptureImage(job.jobId, 'wrong-owner-token')).toThrow(/not found or access denied/);
    expect(getCentralCaptureImage(job.jobId, job.ownerToken)).toEqual(Buffer.from('png'));
  });

  it('deduplicates outstanding requests without sharing capabilities between callers', () => {
    setExtensionConnection(() => {});
    const first = createCentralCaptureJob(firstUrl);
    const second = createCentralCaptureJob(firstUrl);
    completeJob(first.jobId, firstUrl);

    expect(getCentralCaptureImage(first.jobId, first.ownerToken)).toEqual(Buffer.from('png'));
    expect(getCentralCaptureImage(second.jobId, second.ownerToken)).toEqual(Buffer.from('png'));
  });

  it('cancels queued jobs and dispatches the next job after active cancellation completes', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));

    const active = createCentralCaptureJob(firstUrl);
    const cancelledWaiting = createCentralCaptureJob(secondUrl);
    const next = createCentralCaptureJob('https://example.com/');

    // Pending cancellation should remove the job immediately.
    expect(
      cancelCentralCaptureJob(cancelledWaiting.jobId, cancelledWaiting.ownerToken).errorCode,
    ).toBe('CANCELLED');

    // Active cancellation should signal Chrome but retain the active slot.
    cancelCentralCaptureJob(active.jobId, active.ownerToken);

    expect(sent.filter((message) => message.type === 'CAPTURE_JOB')).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({
      type: 'CANCEL_JOB',
      jobId: active.jobId,
    });

    // Chrome confirms cancellation.
    receiveExtensionResult({
      jobId: active.jobId,
      error: { code: 'CANCELLED' },
    });

    expect(getCentralCaptureJob(active.jobId, active.ownerToken)).toMatchObject({
      status: 'FAILED',
      errorCode: 'CANCELLED',
    });

    // The next job should now be dispatched.
    expect(sent.filter((message) => message.type === 'CAPTURE_JOB')).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({
      type: 'CAPTURE_JOB',
      jobId: next.jobId,
    });

    // A late result from the cancelled job must not affect the next job.
    receiveExtensionResult({
      jobId: active.jobId,
      error: { code: 'CAPTURE_FAILED' },
    });

    expect(getCentralCaptureStatus()).toMatchObject({
      processing: true,
      queueLength: 0,
    });

    expect(getCentralCaptureJob(next.jobId, next.ownerToken).status).toBe('PROCESSING');
  });

  it('does not accept a successful screenshot after active cancellation', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));

    const active = createCentralCaptureJob(firstUrl);
    const next = createCentralCaptureJob(secondUrl);

    cancelCentralCaptureJob(active.jobId, active.ownerToken);

    // Chrome returns a successful screenshot after cancellation was requested.
    receiveExtensionResult({
      jobId: active.jobId,
      captureRequestId: active.captureRequestId,
      result: {
        dataUrl: 'data:image/png;base64,cG5n',
        width: 1280,
        height: 900,
        finalUrl: firstUrl,
        capturedAt: new Date().toISOString(),
        warnings: [],
      },
    });

    expect(getCentralCaptureJob(active.jobId, active.ownerToken)).toMatchObject({
      status: 'FAILED',
      errorCode: 'CANCELLED',
    });

    expect(() => getCentralCaptureImage(active.jobId, active.ownerToken))
      .toThrow('The screenshot is not ready.');

    expect(getCentralCaptureJob(next.jobId, next.ownerToken).status)
      .toBe('PROCESSING');
  });

  it('rejects new requests when the outstanding queue limit is reached', () => {
    const originalLimit = config.captureQueueMaxSize;
    config.captureQueueMaxSize = 1;

    try {
      setExtensionConnection(() => {});
      createCentralCaptureJob(firstUrl);

      expect(() => createCentralCaptureJob(secondUrl)).toThrow(
        'The capture queue is full.',
      );
    } finally {
      config.captureQueueMaxSize = originalLimit;
    }
  });

  it('rejects new requests when the retained job limit is reached', () => {
    const originalLimit = config.captureMaxRetainedJobs;
    config.captureMaxRetainedJobs = 1;

    try {
      setExtensionConnection(() => {});
      const first = createCentralCaptureJob(firstUrl);
      completeJob(first.jobId, firstUrl);

      expect(() => createCentralCaptureJob(secondUrl)).toThrow(
        'The temporary capture result store is full.',
      );
    } finally {
      config.captureMaxRetainedJobs = originalLimit;
    }
  });

  it('rejects screenshots that exceed the total screenshot memory limit', () => {
    const originalLimit = config.captureMaxMemoryBytes;
    config.captureMaxMemoryBytes = 2;

    try {
      setExtensionConnection(() => {});
      const job = createCentralCaptureJob(firstUrl);
      completeJob(job.jobId, firstUrl);

      expect(getCentralCaptureJob(job.jobId, job.ownerToken)).toMatchObject({
        status: 'FAILED',
        errorCode: 'SCREENSHOT_STORE_FULL',
      });

      expect(() => getCentralCaptureImage(job.jobId, job.ownerToken))
        .toThrow('The screenshot is not ready.');
    } finally {
      config.captureMaxMemoryBytes = originalLimit;
    }
  });

  it('fails active work on extension disconnect and reports disconnected state', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl);
    setExtensionConnection(undefined);

    expect(getCentralCaptureStatus()).toMatchObject({ chromeConnected: false, processing: false });
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).errorCode).toBe('CENTRAL_EXTENSION_DISCONNECTED');
  });

  it('reports the bridge as disconnected when a request expires before dispatch', async () => {
    vi.useFakeTimers();
    const job = createCentralCaptureJob(firstUrl);
    await vi.advanceTimersByTimeAsync(120000);
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).errorCode).toBe('CENTRAL_EXTENSION_DISCONNECTED');
  });

  it('times out active jobs and advances the queue without running captures concurrently', async () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const first = createCentralCaptureJob(firstUrl);
    await vi.advanceTimersByTimeAsync(60000);
    const second = createCentralCaptureJob(secondUrl);

    await vi.advanceTimersByTimeAsync(60000);
    expect(getCentralCaptureJob(first.jobId, first.ownerToken).errorCode).toBe('EXTENSION_REQUEST_NOT_RECEIVED');
    expect(getCentralCaptureJob(second.jobId, second.ownerToken).status).toBe('PROCESSING');
    const captures = sent.filter((message) => message.type === 'CAPTURE_JOB');
    expect(captures).toHaveLength(2);
    expect(captures[1]).toMatchObject({ type: 'CAPTURE_JOB', jobId: second.jobId });
  });

  it('reports the active screenshot stage on timeout and releases the next queued request', async () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const first = createCentralCaptureJob(firstUrl);
    receiveExtensionAcknowledgement(first.jobId, first.captureRequestId);
    receiveExtensionProgress(first.jobId, 'Capturing page', {
      captureRequestId: first.captureRequestId,
      stage: 'screenshot.capture',
      status: 'started',
      tabId: 17,
    });

    await vi.advanceTimersByTimeAsync(60000);
    const second = createCentralCaptureJob(secondUrl);
    await vi.advanceTimersByTimeAsync(60000);
    expect(getCentralCaptureJob(first.jobId, first.ownerToken).errorCode).toBe('SCREENSHOT_CAPTURE_TIMEOUT');
    expect(getCentralCaptureJob(second.jobId, second.ownerToken).status).toBe('PROCESSING');
    expect(sent.filter((message) => message.type === 'CAPTURE_JOB')[1]).toMatchObject({
      jobId: second.jobId,
      type: 'CAPTURE_JOB',
    });
  });

  it('rejects an invalid screenshot result URL', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl);
    receiveExtensionResult({
      jobId: job.jobId,
      result: {
        dataUrl: 'data:image/png;base64,cG5n',
        width: 1280,
        height: 900,
        finalUrl: 'javascript:alert(1)',
        capturedAt: new Date().toISOString(),
        warnings: [],
      },
    });
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).errorCode).toBe('TARGET_MISMATCH');
  });
});
