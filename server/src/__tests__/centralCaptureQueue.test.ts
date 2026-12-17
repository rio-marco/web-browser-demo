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

const firstUrl = 'https://mail.google.com/mail/u/0/#inbox/18c1abcdef123456';
const secondUrl = 'https://mail.google.com/mail/u/0/#inbox/18c1fedcba654321';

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
    const first = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    const second = createCentralCaptureJob(secondUrl, '18c1fedcba654321');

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
    const first = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    const duplicate = createCentralCaptureJob(firstUrl, '18c1abcdef123456');

    expect(duplicate.jobId).toBe(first.jobId);
    expect(duplicate.ownerToken).not.toBe(first.ownerToken);
    expect(getCentralCaptureJob(first.jobId, duplicate.ownerToken).status).toBe('PROCESSING');
  });

  it('isolates status and screenshot delivery by per-request owner capability', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    completeJob(job.jobId, firstUrl);

    expect(() => getCentralCaptureJob(job.jobId, 'wrong-owner-token')).toThrow(/not found or access denied/);
    expect(() => getCentralCaptureImage(job.jobId, 'wrong-owner-token')).toThrow(/not found or access denied/);
    expect(getCentralCaptureImage(job.jobId, job.ownerToken)).toEqual(Buffer.from('png'));
  });

  it('deduplicates outstanding requests without sharing capabilities between callers', () => {
    setExtensionConnection(() => {});
    const first = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    const second = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    completeJob(first.jobId, firstUrl);

    expect(getCentralCaptureImage(first.jobId, first.ownerToken)).toEqual(Buffer.from('png'));
    expect(getCentralCaptureImage(second.jobId, second.ownerToken)).toEqual(Buffer.from('png'));
  });

  it('cancels a queued job and signals cancellation for an active job', () => {
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const active = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    const waiting = createCentralCaptureJob(secondUrl, '18c1fedcba654321');
    expect(cancelCentralCaptureJob(waiting.jobId, waiting.ownerToken).errorCode).toBe('CANCELLED');

    cancelCentralCaptureJob(active.jobId, active.ownerToken);
    expect(sent.at(-1)).toMatchObject({ type: 'CANCEL_JOB', jobId: active.jobId });
    receiveExtensionResult({ jobId: active.jobId, error: { code: 'CANCELLED' } });
    expect(getCentralCaptureJob(active.jobId, active.ownerToken).status).toBe('FAILED');
  });

  it('fails active work on extension disconnect and reports disconnected state', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    setExtensionConnection(undefined);

    expect(getCentralCaptureStatus()).toMatchObject({ chromeConnected: false, processing: false });
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).errorCode).toBe('EXTENSION_DISCONNECTED');
  });

  it('times out active jobs and advances the queue without running captures concurrently', async () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    setExtensionConnection((message) => sent.push(message));
    const first = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    const second = createCentralCaptureJob(secondUrl, '18c1fedcba654321');

    await vi.advanceTimersByTimeAsync(120000);
    expect(getCentralCaptureJob(first.jobId, first.ownerToken).errorCode).toBe('JOB_TIMEOUT');
    const captures = sent.filter((message) => message.type === 'CAPTURE_JOB');
    expect(captures).toHaveLength(2);
    expect(captures[1]).toMatchObject({ type: 'CAPTURE_JOB', jobId: second.jobId });
  });

  it('rejects a completion that does not verify the requested Gmail message ID', () => {
    setExtensionConnection(() => {});
    const job = createCentralCaptureJob(firstUrl, '18c1abcdef123456');
    completeJob(job.jobId, secondUrl);
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).errorCode).toBe('TARGET_MISMATCH');
  });
});
