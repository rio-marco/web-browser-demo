import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { config } from '../config/env.js';

export type CentralJobStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
export type CentralCaptureMode = 'REQUESTED_URL' | 'CURRENT_PAGE';

interface CentralCaptureJob {
  id: string;
  ownerHashes: Buffer[];
  url: string;
  captureMode: CentralCaptureMode;
  status: CentralJobStatus;
  createdAt: string;
  updatedAt: string;
  progress: string;
  error?: string;
  errorCode?: string;
  finalUrl?: string;
  width?: number;
  height?: number;
  capturedAt?: string;
  warnings: string[];
  image?: Buffer;
  timeout?: ReturnType<typeof setTimeout>;
  expiry?: ReturnType<typeof setTimeout>;
}

export interface ExtensionCaptureResult {
  jobId: string;
  result?: {
    dataUrl: string;
    width: number;
    height: number;
    finalUrl: string;
    capturedAt: string;
    warnings?: string[];
  };
  error?: { code?: string; message?: string };
}

type ExtensionMessage = Record<string, unknown>;
type ExtensionSender = (message: ExtensionMessage) => void;

const jobs = new Map<string, CentralCaptureJob>();
const pending: string[] = [];
let extensionSender: ExtensionSender | undefined;
let activeJobId: string | undefined;
let storedScreenshotBytes = 0;

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function hasJobAccess(job: CentralCaptureJob, token: string | undefined): boolean {
  if (!token) return false;
  const provided = hashToken(token);
  return job.ownerHashes.some((ownerHash) => timingSafeEqual(ownerHash, provided));
}

function isValidHttpResultUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function publicJob(job: CentralCaptureJob) {
  return {
    jobId: job.id,
    status: job.status,
    queuePosition: job.status === 'PENDING'
      ? pending.indexOf(job.id) + (activeJobId ? 2 : 1)
      : 0,
    progress: job.progress,
    error: job.error,
    errorCode: job.errorCode,
    sourceUrl: job.url,
    finalUrl: job.finalUrl,
    width: job.width,
    height: job.height,
    capturedAt: job.capturedAt,
    warnings: job.warnings,
    createdAt: job.createdAt,
  };
}

function finish(job: CentralCaptureJob, status: 'COMPLETED' | 'FAILED', error?: string, errorCode?: string) {
  if (job.timeout) clearTimeout(job.timeout);
  job.status = status;
  job.error = error;
  job.errorCode = errorCode;
  job.progress = status === 'COMPLETED' ? 'Screenshot ready.' : error || 'Capture failed.';
  job.updatedAt = new Date().toISOString();
  job.expiry = setTimeout(() => {
    if (job.expiry) clearTimeout(job.expiry);
    if (job.image) storedScreenshotBytes -= job.image.length;
    jobs.delete(job.id);
  }, config.captureJobRetentionMs);
  job.expiry.unref?.();
}

function dispatchNext() {
  if (!extensionSender || activeJobId) return;
  while (pending.length) {
    const id = pending.shift();
    const job = id ? jobs.get(id) : undefined;
    if (!job || job.status !== 'PENDING') continue;
    activeJobId = job.id;
    job.status = 'PROCESSING';
    job.progress = 'Sending the website URL to the central Chrome browser.';
    job.updatedAt = new Date().toISOString();
    try {
      extensionSender({ type: 'CAPTURE_JOB', jobId: job.id, url: job.url, captureMode: job.captureMode });
    } catch {
      activeJobId = undefined;
      finish(job, 'FAILED', 'The central Chrome extension connection was lost.', 'EXTENSION_DISCONNECTED');
      continue;
    }
    return;
  }
}

export function createCentralCaptureJob(url: string, captureMode: CentralCaptureMode = 'REQUESTED_URL') {
  const duplicate = Array.from(jobs.values()).find((job) => (
    job.url === url && job.captureMode === captureMode && (job.status === 'PENDING' || job.status === 'PROCESSING')
  ));
  const ownerToken = randomBytes(32).toString('base64url');
  if (duplicate && duplicate.ownerHashes.length < 50) {
    duplicate.ownerHashes.push(hashToken(ownerToken));
    return { ...publicJob(duplicate), ownerToken };
  }

  const outstanding = Array.from(jobs.values()).filter((job) => job.status === 'PENDING' || job.status === 'PROCESSING').length;
  if (jobs.size >= config.captureMaxRetainedJobs) {
    throw Object.assign(new Error('The temporary capture result store is full. Please try again shortly.'), { statusCode: 429 });
  }
  if (outstanding >= config.captureQueueMaxSize) {
    throw Object.assign(new Error('The capture queue is full. Please try again shortly.'), { statusCode: 429 });
  }

  const id = nanoid(18);
  const now = new Date().toISOString();
  const job: CentralCaptureJob = {
    id,
    ownerHashes: [hashToken(ownerToken)],
    url,
    captureMode,
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
    progress: 'Waiting for the central Chrome browser.',
    warnings: [],
  };
  jobs.set(id, job);
  pending.push(id);
  job.timeout = setTimeout(() => {
    if (job.status !== 'PENDING' && job.status !== 'PROCESSING') return;
    const wasActive = activeJobId === job.id;
    if (!wasActive) {
      const index = pending.indexOf(job.id);
      if (index >= 0) pending.splice(index, 1);
    }
    finish(job, 'FAILED', 'Capture timed out. Check the central Chrome browser and try again.', 'JOB_TIMEOUT');
    if (wasActive) {
      try { extensionSender?.({ type: 'CANCEL_JOB', jobId: job.id }); } catch { /* bridge is already unavailable */ }
      activeJobId = undefined;
      dispatchNext();
    }
  }, config.captureJobTimeoutMs);
  job.timeout.unref?.();
  dispatchNext();
  return { ...publicJob(job), ownerToken };
}

export function getCentralCaptureJob(id: string, ownerToken: string | undefined) {
  const job = jobs.get(id);
  if (!job || !hasJobAccess(job, ownerToken)) {
    throw Object.assign(new Error('Capture job not found or access denied.'), { statusCode: 404 });
  }
  return publicJob(job);
}

export function getCentralCaptureImage(id: string, ownerToken: string | undefined): Buffer {
  const job = jobs.get(id);
  if (!job || !hasJobAccess(job, ownerToken)) {
    throw Object.assign(new Error('Capture job not found or access denied.'), { statusCode: 404 });
  }
  if (job.status !== 'COMPLETED' || !job.image) {
    throw Object.assign(new Error('The screenshot is not ready.'), { statusCode: 409 });
  }
  return job.image;
}

export function cancelCentralCaptureJob(id: string, ownerToken: string | undefined) {
  const job = jobs.get(id);
  if (!job || !hasJobAccess(job, ownerToken)) {
    throw Object.assign(new Error('Capture job not found or access denied.'), { statusCode: 404 });
  }
  if (job.status === 'PENDING') {
    const index = pending.indexOf(job.id);
    if (index >= 0) pending.splice(index, 1);
    finish(job, 'FAILED', 'Capture request was cancelled.', 'CANCELLED');
  } else if (job.status === 'PROCESSING') {
    job.progress = 'Cancellation requested; waiting for Chrome to stop safely.';
    job.updatedAt = new Date().toISOString();
    try { extensionSender?.({ type: 'CANCEL_JOB', jobId: job.id }); } catch { /* result will fail on bridge disconnect or timeout */ }
  }
  return publicJob(job);
}

export function setExtensionConnection(sender?: ExtensionSender) {
  extensionSender = sender;
  if (!sender && activeJobId) {
    const job = jobs.get(activeJobId);
    activeJobId = undefined;
    if (job && job.status === 'PROCESSING') {
      finish(job, 'FAILED', 'The central Chrome extension disconnected during capture.', 'EXTENSION_DISCONNECTED');
    }
  }
  dispatchNext();
}

export function receiveExtensionProgress(jobId: string, progress: string) {
  const job = jobs.get(jobId);
  if (!job || job.status !== 'PROCESSING' || activeJobId !== jobId) return;
  job.progress = progress.slice(0, 200);
  job.updatedAt = new Date().toISOString();
}

export function receiveExtensionResult(message: ExtensionCaptureResult) {
  const job = jobs.get(message.jobId);
  if (!job || job.status !== 'PROCESSING' || activeJobId !== message.jobId) return;

  if (message.error) {
    const code = message.error.code || 'CAPTURE_FAILED';
    const safeMessage = code === 'LOGIN_REQUIRED'
      ? 'Login is required on this website in the central Chrome profile. Sign in there and retry.'
      : code === 'TARGET_MISMATCH'
        ? 'Chrome could not verify that the requested website loaded. No screenshot was returned.'
        : code === 'TAB_CREATE_FAILED'
          ? 'A capture tab could not be opened in the central Chrome profile.'
          : code === 'CANCELLED'
            ? 'Capture request was cancelled.'
            : 'The central Chrome browser could not capture this website.';
    finish(job, 'FAILED', safeMessage, code);
  } else {
    const result = message.result;
    const match = result?.dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/);
    const maxBase64Length = Math.ceil(config.maxScreenshotBytes * 4 / 3) + 32;
    if (!result || !match || result.dataUrl.length > maxBase64Length) {
      finish(job, 'FAILED', 'Chrome returned an invalid or oversized screenshot.', 'INVALID_SCREENSHOT');
    } else if (!Number.isInteger(result.width) || result.width <= 0
      || !Number.isInteger(result.height) || result.height <= 0
      || !isValidHttpResultUrl(result.finalUrl)) {
      finish(job, 'FAILED', 'Chrome did not return a valid captured website result.', 'TARGET_MISMATCH');
    } else {
      const image = Buffer.from(match[1], 'base64');
      if (image.length > config.maxScreenshotBytes) {
        finish(job, 'FAILED', 'The screenshot is too large to deliver safely.', 'SCREENSHOT_TOO_LARGE');
      } else if (image.length + storedScreenshotBytes > config.captureMaxMemoryBytes) {
        finish(job, 'FAILED', 'Temporary screenshot capacity is full. Please retry after earlier results expire.', 'SCREENSHOT_STORE_FULL');
      } else {
        job.image = image;
        storedScreenshotBytes += image.length;
        job.finalUrl = result.finalUrl;
        job.width = result.width;
        job.height = result.height;
        job.capturedAt = result.capturedAt;
        job.warnings = Array.isArray(result.warnings) ? result.warnings.slice(0, 10).map((warning) => String(warning).slice(0, 200)) : [];
        finish(job, 'COMPLETED');
      }
    }
  }
  activeJobId = undefined;
  dispatchNext();
}

export function getCentralCaptureStatus() {
  return {
    backendConnected: true,
    chromeConnected: Boolean(extensionSender),
    queueLength: pending.filter((id) => jobs.get(id)?.status === 'PENDING').length,
    processing: Boolean(activeJobId),
  };
}

export function clearCentralCaptureJobsForTests() {
  for (const job of jobs.values()) {
    if (job.timeout) clearTimeout(job.timeout);
    if (job.expiry) clearTimeout(job.expiry);
  }
  jobs.clear();
  storedScreenshotBytes = 0;
  pending.length = 0;
  extensionSender = undefined;
  activeJobId = undefined;
}
