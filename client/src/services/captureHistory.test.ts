import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearCaptureHistory,
  deleteCaptureHistoryEntry,
  getCaptureHistory,
  loadCaptureHistory,
  recordCaptureAttempt,
  updateCaptureHistoryStatus,
} from './captureHistory';

beforeEach(() => {
  localStorage.clear();
});

describe('capture history storage', () => {
  it('saves a new URL without storing screenshot data', () => {
    const history = recordCaptureAttempt('https://example.com/path?query=1#section', '2026-02-01T10:00:00.000Z');

    expect(history).toEqual([{
      url: 'https://example.com/path?query=1#section',
      hostname: 'example.com',
      lastAttemptedAt: '2026-02-01T10:00:00.000Z',
      status: 'pending',
      captureCount: 1,
    }]);
    expect(localStorage.getItem('website-screenshot-capture-history')).not.toContain('data:image');
  });

  it('updates the normalized URL instead of creating a duplicate and increments its count', () => {
    recordCaptureAttempt('https://EXAMPLE.com', '2026-02-01T10:00:00.000Z');
    const history = recordCaptureAttempt('https://example.com/', '2026-02-02T10:00:00.000Z');

    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      url: 'https://example.com/',
      lastAttemptedAt: '2026-02-02T10:00:00.000Z',
      captureCount: 2,
      status: 'pending',
    });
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
    recordCaptureAttempt('https://success.example');
    recordCaptureAttempt('https://failure.example');

    updateCaptureHistoryStatus('https://success.example/', 'success');
    updateCaptureHistoryStatus('https://failure.example/', 'failed');

    expect(getCaptureHistory().find((entry) => entry.hostname === 'success.example')?.status).toBe('success');
    expect(getCaptureHistory().find((entry) => entry.hostname === 'failure.example')?.status).toBe('failed');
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
    recordCaptureAttempt('https://keep.example');
    recordCaptureAttempt('https://delete.example');

    expect(deleteCaptureHistoryEntry('https://delete.example')).toHaveLength(1);
    expect(getCaptureHistory()[0].hostname).toBe('keep.example');
  });

  it('clears all saved history', () => {
    recordCaptureAttempt('https://example.com');

    expect(clearCaptureHistory()).toEqual([]);
    expect(getCaptureHistory()).toEqual([]);
  });
});
