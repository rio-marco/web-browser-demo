import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelCentralCaptureJob,
  clearCentralCaptureJobsForTests,
  createCentralCaptureJob,
  getCentralCaptureImage,
  getCentralCaptureJob,
  getCentralCaptureStatus,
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
  it('queues jobs serially and reports each request’s queue position and progress', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const first = createCentralCaptureJob(firstUrl);
    const second = createCentralCaptureJob(secondUrl);

    expect(first.status).toBe('PROCESSING');
    expect(second.status).toBe('PENDING');
    expect(second.queuePosition).toBe(2);
    expect(sent).toHaveLength(1);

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

  it('cancels a queued job and signals cancellation for an active job', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const active = createCentralCaptureJob(firstUrl);
    const waiting = createCentralCaptureJob(secondUrl);
    expect(cancelCentralCaptureJob(waiting.jobId, waiting.ownerToken).errorCode).toBe('CANCELLED');

    cancelCentralCaptureJob(active.jobId, active.ownerToken);
    expect(sent.at(-1)).toMatchObject({ type: 'CANCEL_JOB', jobId: active.jobId });
    receiveExtensionResult({ jobId: active.jobId, error: { code: 'CANCELLED' } });
    expect(getCentralCaptureJob(active.jobId, active.ownerToken).status).toBe('FAILED');
  });

  it('fails active work on extension disconnect and reports disconnected state', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl);
    setExtensionConnection(undefined);

    expect(getCentralCaptureStatus()).toMatchObject({ chromeConnected: false, processing: false });
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).errorCode).toBe('EXTENSION_DISCONNECTED');
  });

  it('times out active jobs and advances the queue without running captures concurrently', async () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const first = createCentralCaptureJob(firstUrl);
    const second = createCentralCaptureJob(secondUrl);

    await vi.advanceTimersByTimeAsync(120000);
    expect(getCentralCaptureJob(first.jobId, first.ownerToken).errorCode).toBe('JOB_TIMEOUT');
    const captures = sent.filter((message) => message.type === 'CAPTURE_JOB');
    expect(captures).toHaveLength(2);
    expect(captures[1]).toMatchObject({ type: 'CAPTURE_JOB', jobId: second.jobId });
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
