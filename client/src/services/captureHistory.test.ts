import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearCaptureHistory,
  deleteCaptureHistoryEntry,
  getCaptureHistory,
  loadCaptureHistory,
  recordCaptureAttempt,
  updateCaptureHistoryUrl,
  updateCaptureHistoryStatus,
} from './captureHistory';

beforeEach(() => {
  localStorage.clear();
});

describe('capture history storage', () => {
  it('saves a new URL without storing screenshot data', () => {
    const history = recordCaptureAttempt('https://example.com/path?query=1#section', '2026-02-01T10:00:00.000Z');

    expect(history[0]).toMatchObject({
      url: 'https://example.com/path?query=1#section',
      hostname: 'example.com',
      lastAttemptedAt: '2026-02-01T10:00:00.000Z',
      status: 'pending',
      captureCount: 1,
    });
    expect(localStorage.getItem('website-screenshot-capture-history')).not.toContain('data:image');
  });

  it('creates an independent record for every capture of the same normalized URL', () => {
    const first = recordCaptureAttempt('https://EXAMPLE.com', '2026-02-01T10:00:00.000Z');
    const history = recordCaptureAttempt('https://example.com/', '2026-02-02T10:00:00.000Z');

    expect(history).toHaveLength(2);
    expect(new Set(history.map((entry) => entry.id)).size).toBe(2);
    expect(history[0]).toMatchObject({
      url: 'https://example.com/',
      lastAttemptedAt: '2026-02-02T10:00:00.000Z',
      captureCount: 1,
      status: 'pending',
    });
    expect(history[1].id).toBe(first[0].id);
  });

  it('omits embedded credentials and authentication parameters from stored URLs', () => {
    const history = recordCaptureAttempt(
      'https://user:password@example.com/path?keep=value&access_token=query-secret#/route?refresh_token=hash-secret',
    );

    expect(history[0].url).toBe('https://example.com/path?keep=value#/route');
    expect(localStorage.getItem('website-screenshot-capture-history')).not.toContain('password');
    expect(localStorage.getItem('website-screenshot-capture-history')).not.toContain('secret');
  });

  it('persists history so it can be loaded again after a page reload', () => {
    recordCaptureAttempt('https://example.com', '2026-02-01T10:00:00.000Z');

    expect(getCaptureHistory()).toHaveLength(1);
    expect(getCaptureHistory()[0].url).toBe('https://example.com/');
  });

  it('marks an interrupted pending attempt as failed after the app reloads', () => {
    recordCaptureAttempt('https://example.com');

    expect(loadCaptureHistory()[0].status).toBe('failed');
    expect(getCaptureHistory()[0].status).toBe('failed');
  });

  it('updates entries to success and failure statuses', () => {
    const successEntry = recordCaptureAttempt('https://success.example')[0];
    const failureEntry = recordCaptureAttempt('https://failure.example')[0];

    updateCaptureHistoryStatus(successEntry.id, 'success', {
      captureId: 'central-job-success',
      width: 1200,
      height: 2400,
      capturedAt: '2026-02-01T10:00:00.000Z',
      finalUrl: successEntry.url,
      sourceUrl: successEntry.url,
      warnings: [],
    });

    updateCaptureHistoryStatus(failureEntry.id, 'failed');

    expect(getCaptureHistory().find((entry) => entry.hostname === 'success.example')?.status).toBe('success');
    expect(getCaptureHistory().find((entry) => entry.hostname === 'success.example')?.screenshotId).toBe(successEntry.id);
    expect(getCaptureHistory().find((entry) => entry.hostname === 'failure.example')?.status).toBe('failed');
  });

  it('updates a refresh record to the actual captured SPA route without replacing its screenshot reference', () => {
    const entry = recordCaptureAttempt('https://mail.google.com/mail/u/0/#inbox')[0];
    updateCaptureHistoryStatus(entry.id, 'success', {
      captureId: 'original-image',
      width: 1200,
      height: 900,
      capturedAt: entry.lastAttemptedAt,
      finalUrl: entry.url,
      sourceUrl: entry.url,
      warnings: [],
    });
    const refreshed = recordCaptureAttempt(entry.url)[0];
    updateCaptureHistoryUrl(refreshed.id, 'https://mail.google.com/mail/u/0/#inbox/message-id');

    expect(getCaptureHistory().find((item) => item.id === refreshed.id)).toMatchObject({
      url: 'https://mail.google.com/mail/u/0/#inbox/message-id',
      hostname: 'mail.google.com',
    });
    expect(getCaptureHistory().find((item) => item.id === entry.id)?.screenshotId).toBe(entry.id);
  });

  it('sorts entries by most recent attempt first', () => {
    recordCaptureAttempt('https://older.example', '2026-02-01T10:00:00.000Z');
    recordCaptureAttempt('https://newer.example', '2026-02-03T10:00:00.000Z');
    recordCaptureAttempt('https://middle.example', '2026-02-02T10:00:00.000Z');

    expect(getCaptureHistory().map((entry) => entry.hostname)).toEqual([
      'newer.example',
      'middle.example',
      'older.example',
    ]);
  });

  it('deletes an individual history entry', () => {
    const keep = recordCaptureAttempt('https://keep.example')[0];
    const remove = recordCaptureAttempt('https://delete.example')[0];

    expect(deleteCaptureHistoryEntry(remove.id)).toHaveLength(1);
    expect(getCaptureHistory()[0].hostname).toBe('keep.example');
    expect(getCaptureHistory()[0].id).toBe(keep.id);
  });

  it('keeps screenshot references separate for records with the same URL', () => {
    const first = recordCaptureAttempt('https://example.com')[0];
    const second = recordCaptureAttempt('https://example.com')[0];
    updateCaptureHistoryStatus(first.id, 'success', {
      captureId: 'job-first', width: 100, height: 200, capturedAt: first.lastAttemptedAt,
      finalUrl: first.url, sourceUrl: first.url, warnings: [],
    });
    updateCaptureHistoryStatus(second.id, 'success', {
      captureId: 'job-second', width: 300, height: 400, capturedAt: second.lastAttemptedAt,
      finalUrl: second.url, sourceUrl: second.url, warnings: [],
    });

    expect(getCaptureHistory().map((entry) => entry.screenshotId)).toEqual([second.id, first.id]);
    expect(getCaptureHistory().map((entry) => entry.screenshot?.captureId)).toEqual(['job-second', 'job-first']);
  });

  it('clears all saved history', () => {
    recordCaptureAttempt('https://example.com');

    expect(clearCaptureHistory()).toEqual([]);
    expect(getCaptureHistory()).toEqual([]);
  });
});
