import type { CaptureHistoryEntry, CaptureHistoryStatus } from '../types';

const STORAGE_KEY = 'website-screenshot-capture-history';
const SENSITIVE_PARAMETER = /token|secret|password|passwd|credential|authorization|authentication|authcode|api[_-]?key|signature|jwt|assertion|session|verifier|(^|[_-])auth([_-]|$)/i;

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

function isCaptureHistoryEntry(value: unknown): value is CaptureHistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.url === 'string'
    && typeof entry.hostname === 'string'
    && typeof entry.lastAttemptedAt === 'string'
    && !Number.isNaN(Date.parse(entry.lastAttemptedAt))
    && (entry.status === 'pending' || entry.status === 'success' || entry.status === 'failed')
    && typeof entry.captureCount === 'number'
    && Number.isInteger(entry.captureCount)
    && entry.captureCount > 0;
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

  return sortByLatestAttempt(parsed.map(({ url, lastAttemptedAt, status, captureCount }) => {
    const normalizedUrl = normalizeUrl(url);
    return {
      url: normalizedUrl.toString(),
      hostname: normalizedUrl.hostname,
      lastAttemptedAt,
      status,
      captureCount,
    };
  }));
}

export function loadCaptureHistory(): CaptureHistoryEntry[] {
  const entries = getCaptureHistory();
  if (!entries.some((entry) => entry.status === 'pending')) return entries;
  return saveHistory(entries.map((entry) => (
    entry.status === 'pending' ? { ...entry, status: 'failed' } : entry
  )));
}

export function recordCaptureAttempt(url: string, attemptedAt = new Date().toISOString()): CaptureHistoryEntry[] {
  const normalizedUrl = normalizeUrl(url);
  const currentHistory = getCaptureHistory();
  const existingEntry = currentHistory.find((entry) => entry.url === normalizedUrl.toString());
  const updatedEntry: CaptureHistoryEntry = {
    url: normalizedUrl.toString(),
    hostname: normalizedUrl.hostname,
    lastAttemptedAt: attemptedAt,
    status: 'pending',
    captureCount: existingEntry ? existingEntry.captureCount + 1 : 1,
  };

  return saveHistory([
    updatedEntry,
    ...currentHistory.filter((entry) => entry.url !== updatedEntry.url),
  ]);
}

export function updateCaptureHistoryStatus(
  url: string,
  status: Exclude<CaptureHistoryStatus, 'pending'>,
): CaptureHistoryEntry[] {
  const normalizedUrl = normalizeUrl(url).toString();
  const currentHistory = getCaptureHistory();
  let foundEntry = false;
  const updatedHistory = currentHistory.map((entry) => {
    if (entry.url !== normalizedUrl) return entry;
    foundEntry = true;
    return { ...entry, status };
  });
  if (!foundEntry) throw new Error('Capture history entry could not be found.');
  return saveHistory(updatedHistory);
}

export function deleteCaptureHistoryEntry(url: string): CaptureHistoryEntry[] {
  const normalizedUrl = normalizeUrl(url).toString();
  return saveHistory(getCaptureHistory().filter((entry) => entry.url !== normalizedUrl));
}

export function clearCaptureHistory(): CaptureHistoryEntry[] {
  localStorage.removeItem(STORAGE_KEY);
  return [];
}
