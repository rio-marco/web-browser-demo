import type { CaptureHistoryEntry, CaptureHistoryStatus, SavedScreenshotMeta } from '../types';

const STORAGE_KEY = 'website-screenshot-capture-history';
const SENSITIVE_PARAMETER = /token|secret|password|passwd|credential|authorization|authentication|authcode|api[_-]?key|signature|jwt|assertion|session|verifier|(^|[_-])auth([_-]|$)/i;

function createId(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function normalizeUrl(url: string): URL {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Capture history only supports HTTP and HTTPS URLs.');
  }
  parsed.username = '';
  parsed.password = '';
  for (const key of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_PARAMETER.test(key)) parsed.searchParams.delete(key);
  }

  if (parsed.hash) {
    const hashContent = parsed.hash.slice(1);
    const queryIndex = hashContent.indexOf('?');
    if (queryIndex >= 0 || hashContent.includes('=')) {
      const hashRoute = queryIndex < 0 ? '' : hashContent.slice(0, queryIndex);
      const hashParams = new URLSearchParams(queryIndex < 0 ? hashContent : hashContent.slice(queryIndex + 1));
      for (const key of [...hashParams.keys()]) {
        if (SENSITIVE_PARAMETER.test(key)) hashParams.delete(key);
      }
      const remainingHash = hashParams.toString();
      parsed.hash = remainingHash ? `${hashRoute ? `${hashRoute}?` : ''}${remainingHash}` : hashRoute;
    }
  }
  return parsed;
}

function sortByLatestAttempt(entries: CaptureHistoryEntry[]): CaptureHistoryEntry[] {
  return entries.sort((a, b) => Date.parse(b.lastAttemptedAt) - Date.parse(a.lastAttemptedAt));
}

function isSavedScreenshotMeta(value: unknown): value is NonNullable<CaptureHistoryEntry['screenshot']> {
  if (!value || typeof value !== 'object') return false;
  const screenshot = value as Record<string, unknown>;
  return typeof screenshot.captureId === 'string'
    && typeof screenshot.width === 'number'
    && Number.isFinite(screenshot.width)
    && typeof screenshot.height === 'number'
    && Number.isFinite(screenshot.height)
    && typeof screenshot.capturedAt === 'string'
    && !Number.isNaN(Date.parse(screenshot.capturedAt))
    && typeof screenshot.finalUrl === 'string'
    && typeof screenshot.sourceUrl === 'string'
    && Array.isArray(screenshot.warnings)
    && screenshot.warnings.every((warning) => typeof warning === 'string');
}

function isCaptureHistoryEntry(value: unknown): value is CaptureHistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.url === 'string'
    && (entry.id === undefined || (typeof entry.id === 'string' && entry.id.length > 0))
    && typeof entry.hostname === 'string'
    && typeof entry.lastAttemptedAt === 'string'
    && !Number.isNaN(Date.parse(entry.lastAttemptedAt))
    && (entry.status === 'pending' || entry.status === 'success' || entry.status === 'failed')
    && typeof entry.captureCount === 'number'
    && Number.isInteger(entry.captureCount)
    && entry.captureCount > 0
    && (entry.screenshotId === undefined || typeof entry.screenshotId === 'string')
    && (entry.screenshot === undefined || isSavedScreenshotMeta(entry.screenshot));
}

function saveHistory(entries: CaptureHistoryEntry[]): CaptureHistoryEntry[] {
  const sortedEntries = sortByLatestAttempt(entries);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sortedEntries));
  return sortedEntries;
}

export function getCaptureHistory(): CaptureHistoryEntry[] {
  const storedHistory = localStorage.getItem(STORAGE_KEY);
  if (storedHistory === null) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(storedHistory);
  } catch {
    throw new Error('Saved capture history could not be read. Clear browser storage to continue.');
  }
  if (!Array.isArray(parsed) || !parsed.every(isCaptureHistoryEntry)) {
    throw new Error('Saved capture history has an invalid format. Clear browser storage to continue.');
  }

  const entries = parsed.map(({ id, url, lastAttemptedAt, status, captureCount, screenshotId, screenshot }) => {
    const normalizedUrl = normalizeUrl(url);
    return {
      id: id || createId(),
      url: normalizedUrl.toString(),
      hostname: normalizedUrl.hostname,
      lastAttemptedAt,
      status,
      captureCount,
      ...(screenshotId ? { screenshotId } : {}),
      ...(screenshot ? { screenshot } : {}),
    };
  });
  if (entries.some((entry, index) => !parsed[index].id)) saveHistory(entries);
  return sortByLatestAttempt(entries);
}

export function loadCaptureHistory(): CaptureHistoryEntry[] {
  const entries = getCaptureHistory();
  if (!entries.some((entry) => entry.status === 'pending')) return entries;
  return saveHistory(entries.map((entry) => (
    entry.status === 'pending' ? { ...entry, status: 'failed' } : entry
  )));
}

export function recordCaptureAttempt(url: string, attemptedAt = new Date().toISOString()): CaptureHistoryEntry[] {
  return createCaptureHistoryRecord(url, attemptedAt).entries;
}

export function createCaptureHistoryRecord(
  url: string,
  attemptedAt = new Date().toISOString(),
): { entries: CaptureHistoryEntry[]; entry: CaptureHistoryEntry } {
  const normalizedUrl = normalizeUrl(url);
  const currentHistory = getCaptureHistory();
  const entry: CaptureHistoryEntry = {
    id: createId(),
    url: normalizedUrl.toString(),
    hostname: normalizedUrl.hostname,
    lastAttemptedAt: attemptedAt,
    status: 'pending',
    captureCount: 1,
  };

  return { entries: saveHistory([entry, ...currentHistory]), entry };
}

export function updateCaptureHistoryStatus(
  id: string,
  status: Exclude<CaptureHistoryStatus, 'pending'>,
  screenshot?: SavedScreenshotMeta,
): CaptureHistoryEntry[] {
  const currentHistory = getCaptureHistory();
  let foundEntry = false;
  const updatedHistory = currentHistory.map((entry) => {
    if (entry.id !== id) return entry;
    foundEntry = true;
    const updatedEntry = { ...entry, status };
    if (screenshot) {
      updatedEntry.screenshotId = id;
      updatedEntry.screenshot = screenshot;
    } else {
      delete updatedEntry.screenshotId;
      delete updatedEntry.screenshot;
    }
    return updatedEntry;
  });
  if (!foundEntry) throw new Error('Capture history record could not be found.');
  return saveHistory(updatedHistory);
}

export function updateCaptureHistoryUrl(id: string, url: string): CaptureHistoryEntry[] {
  const normalizedUrl = normalizeUrl(url);
  const currentHistory = getCaptureHistory();
  let foundEntry = false;
  const updatedHistory = currentHistory.map((entry) => {
    if (entry.id !== id) return entry;
    foundEntry = true;
    return { ...entry, url: normalizedUrl.toString(), hostname: normalizedUrl.hostname };
  });
  if (!foundEntry) throw new Error('Capture history record could not be found.');
  return saveHistory(updatedHistory);
}

export function deleteCaptureHistoryEntry(id: string): CaptureHistoryEntry[] {
  return saveHistory(getCaptureHistory().filter((entry) => entry.id !== id));
}

export function clearCaptureHistory(): CaptureHistoryEntry[] {
  localStorage.removeItem(STORAGE_KEY);
  return [];
}
