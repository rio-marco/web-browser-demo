import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { config } from '../config/env.js';

export type CentralJobStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
export type CentralCaptureMode = 'REQUESTED_URL' | 'CURRENT_PAGE';

interface CentralCaptureJob {
  id: string;
  captureRequestId: string;
  ownerHashes: Buffer[];
  url: string;
  captureMode: CentralCaptureMode;
  status: CentralJobStatus;
  createdAt: string;
  updatedAt: string;
  progress: string;
  stage: string;
  extensionReceived: boolean;
  cancellationRequested: boolean;
  startedAtMs: number;
  timeoutAtMs: number;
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
  captureRequestId?: string;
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

interface ExtensionStage {
  captureRequestId?: string;
  stage?: string;
  status?: 'started' | 'completed' | 'failed';
  tabId?: number;
  elapsedMs?: number;
  errorCode?: string;
}

const jobs = new Map<string, CentralCaptureJob>();
const pending: string[] = [];
let extensionSender: ExtensionSender | undefined;
let activeJobId: string | undefined;
let storedScreenshotBytes = 0;
const diagnosticStages = new Set([
  'extension.queue',
  'extension.receive',
  'bridge.response',
  'tab.select',
  'tab.focus.snapshot',
  'tab.create',
  'tab.close',
  'tab.navigate',
  'tab.wait',
  'tab.inspect',
  'page.prepare',
  'debugger.attach',
  'debugger.enable',
  'debugger.detach',
  'screenshot.metrics',
  'screenshot.capture',
]);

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
    captureRequestId: job.captureRequestId,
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

function logStage(
  job: CentralCaptureJob,
  stage: string,
  status: 'started' | 'completed' | 'failed',
  details: { tabId?: number; errorCode?: string; elapsedMs?: number } = {},
) {
  const logger = status === 'failed' ? console.error : console.info;
  logger('[central-capture]', {
    captureRequestId: job.captureRequestId,
    queueJobId: job.id,
    stage,
    tabId: details.tabId,
    elapsedMs: details.elapsedMs ?? Date.now() - job.startedAtMs,
    status,
    errorCode: details.errorCode,
  });
}

function finish(job: CentralCaptureJob, status: 'COMPLETED' | 'FAILED', error?: string, errorCode?: string) {
  if (job.timeout) clearTimeout(job.timeout);
  job.status = status;
  job.error = error;
  job.errorCode = errorCode;
  job.progress = status === 'COMPLETED' ? 'Screenshot ready.' : error || 'Capture failed.';
  job.updatedAt = new Date().toISOString();
  logStage(job, 'queue.job', status === 'COMPLETED' ? 'completed' : 'failed', { errorCode });
  job.expiry = setTimeout(() => {
    if (job.expiry) clearTimeout(job.expiry);
    if (job.image) storedScreenshotBytes -= job.image.length;
    jobs.delete(job.id);
  }, config.captureJobRetentionMs);
  job.expiry.unref?.();
}

function scheduleJobTimeout(job: CentralCaptureJob, timeoutMs: number) {
  if (job.timeout) clearTimeout(job.timeout);

  job.timeoutAtMs = Date.now() + timeoutMs;

  job.timeout = setTimeout(() => {
    if (job.status !== 'PENDING' && job.status !== 'PROCESSING') return;

    const wasActive = activeJobId === job.id;

    if (!wasActive) {
      const index = pending.indexOf(job.id);
      if (index >= 0) pending.splice(index, 1);
    }

    let errorCode = 'BRIDGE_REQUEST_TIMEOUT';
    let error = 'The central Chrome capture request timed out.';

    if (!wasActive) {
      if (!extensionSender) {
        errorCode = 'CENTRAL_EXTENSION_DISCONNECTED';
        error = 'The central Chrome extension is disconnected; reconnect it and retry.';
      } else {
        errorCode = 'CAPTURE_QUEUE_TIMEOUT';
        error = 'Capture timed out while waiting in the central capture queue.';
      }
    } else if (!job.extensionReceived) {
      errorCode = 'EXTENSION_REQUEST_NOT_RECEIVED';
      error = 'The central Chrome extension did not acknowledge the capture request.';
    } else if (job.stage === 'page.prepare') {
      errorCode = 'TAB_PREPARATION_TIMEOUT';
      error = 'Page preparation timed out in the central Chrome tab.';
    } else if (job.stage === 'debugger.attach') {
      errorCode = 'DEBUGGER_ATTACH_FAILED';
      error = 'Chrome DevTools could not attach to the capture tab before the deadline.';
    } else if (job.stage === 'debugger.enable') {
      errorCode = 'DEBUGGER_ATTACH_FAILED';
      error = 'Chrome DevTools could not enable page capture before the deadline.';
    } else if (job.stage === 'screenshot.metrics') {
      errorCode = 'SCREENSHOT_CAPTURE_FAILED';
      error = 'Chrome DevTools could not measure the page before the deadline.';
    } else if (job.stage === 'screenshot.capture') {
      errorCode = 'SCREENSHOT_CAPTURE_TIMEOUT';
      error = 'Chrome did not finish capturing the screenshot before the deadline.';
    } else if (job.stage === 'bridge.response') {
      errorCode = 'SCREENSHOT_RESPONSE_NOT_RECEIVED';
      error = 'The central Chrome extension did not return the screenshot result.';
    } else if (job.stage === 'tab.navigate') {
      errorCode = 'TAB_NAVIGATION_FAILED';
      error = 'The central Chrome tab did not finish navigating before the deadline.';
    } else if (job.stage === 'tab.wait') {
      errorCode = job.captureMode === 'CURRENT_PAGE'
        ? 'TAB_LOAD_TIMEOUT'
        : 'TAB_NAVIGATION_FAILED';
      error = job.captureMode === 'CURRENT_PAGE'
        ? 'The current central Chrome page did not become ready before the deadline.'
        : 'The website did not become ready in the central Chrome tab before the deadline.';
    } else if (job.stage === 'tab.select') {
      errorCode = 'TAB_SELECTION_FAILED';
      error = 'Chrome did not finish checking its open tabs before the deadline.';
    } else if (job.stage === 'tab.create') {
      errorCode = 'TAB_CREATE_FAILED';
      error = 'Chrome did not open an inactive capture tab before the deadline.';
    }

    logStage(job, job.stage, 'failed', { errorCode });
    finish(job, 'FAILED', error, errorCode);

    if (wasActive) {
      try {
        extensionSender?.({
          type: 'CANCEL_JOB',
          jobId: job.id,
          captureRequestId: job.captureRequestId,
        });
      } catch {
        // Bridge is already unavailable.
      }

      activeJobId = undefined;
      dispatchNext();
    }
  }, timeoutMs);

  job.timeout.unref?.();
}

function dispatchNext() {
  if (!extensionSender || activeJobId) return;
  while (pending.length) {
    const id = pending.shift();
    const job = id ? jobs.get(id) : undefined;
    if (!job || job.status !== 'PENDING') continue;
    activeJobId = job.id;
    job.status = 'PROCESSING';
    scheduleJobTimeout(job, config.captureExecutionTimeoutMs);
    job.stage = 'bridge.dispatch';
    job.progress = 'Sending the website URL to the central Chrome browser.';
    job.updatedAt = new Date().toISOString();
    logStage(job, 'queue.wait', 'completed');
    logStage(job, 'bridge.dispatch', 'started');
    try {
      extensionSender({
        type: 'CAPTURE_JOB',
        jobId: job.id,
        captureRequestId: job.captureRequestId,
        url: job.url,
        captureMode: job.captureMode,
        timeoutMs: Math.max(0, job.timeoutAtMs - Date.now() - 5000),
      });
      logStage(job, 'bridge.dispatch', 'completed');
    } catch {
      activeJobId = undefined;
      finish(job, 'FAILED', 'The central Chrome extension connection was lost while sending the request.', 'CENTRAL_EXTENSION_DISCONNECTED');
      continue;
    }
    return;
  }
}

export function createCentralCaptureJob(
  url: string,
  captureMode: CentralCaptureMode = 'REQUESTED_URL',
  captureRequestId = nanoid(12),
) {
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
    captureRequestId,
    ownerHashes: [hashToken(ownerToken)],
    url,
    captureMode,
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
    progress: 'Waiting for the central Chrome browser.',
    stage: 'queue.wait',
    extensionReceived: false,
    startedAtMs: Date.now(),
    timeoutAtMs: Date.now() + config.captureJobTimeoutMs,
    warnings: [],
    cancellationRequested: false,
  };
  jobs.set(id, job);
  pending.push(id);
  logStage(job, 'api.accepted', 'started');
  logStage(job, 'api.accepted', 'completed');
  logStage(job, 'queue.wait', 'started');
  scheduleJobTimeout(job, config.captureQueueWaitTimeoutMs);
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
    job.cancellationRequested = true;
    job.progress = 'Cancellation requested; waiting for Chrome to stop safely.';
    job.updatedAt = new Date().toISOString();
    try {
      extensionSender?.({
        type: 'CANCEL_JOB',
        jobId: job.id,
        captureRequestId: job.captureRequestId,
      });
    } catch { /* result will fail on bridge disconnect or timeout */ }
  }
  return publicJob(job);
}

export function setExtensionConnection(sender?: ExtensionSender) {
  extensionSender = sender;
  console.info('[central-capture]', {
    captureRequestId: undefined,
    queueJobId: undefined,
    stage: 'bridge.connection',
    elapsedMs: 0,
    status: sender ? 'completed' : 'failed',
    errorCode: sender ? undefined : 'CENTRAL_EXTENSION_DISCONNECTED',
  });
  if (!sender && activeJobId) {
    const job = jobs.get(activeJobId);
    activeJobId = undefined;
    if (job && job.status === 'PROCESSING') {
      finish(job, 'FAILED', 'The central Chrome extension disconnected during capture.', 'CENTRAL_EXTENSION_DISCONNECTED');
    }
  }
  dispatchNext();
}

export function receiveExtensionAcknowledgement(jobId: string, captureRequestId?: string) {
  const job = jobs.get(jobId);
  if (!job || job.status !== 'PROCESSING' || activeJobId !== jobId) return;
  if (captureRequestId && captureRequestId !== job.captureRequestId) {
    logStage(job, 'bridge.correlation', 'failed', { errorCode: 'BRIDGE_REQUEST_MISMATCH' });
    return;
  }
  job.extensionReceived = true;
  job.stage = 'extension.receive';
  job.progress = 'The central Chrome extension received the capture request.';
  job.updatedAt = new Date().toISOString();
  logStage(job, 'extension.receive', 'completed');
}

export function receiveExtensionProgress(jobId: string, progress: string, stage: ExtensionStage = {}) {
  const job = jobs.get(jobId);
  if (!job || job.status !== 'PROCESSING' || activeJobId !== jobId) return;
  if (stage.captureRequestId && stage.captureRequestId !== job.captureRequestId) {
    logStage(job, 'bridge.correlation', 'failed', { errorCode: 'BRIDGE_REQUEST_MISMATCH' });
    return;
  }
  job.progress = progress.slice(0, 200);
  job.updatedAt = new Date().toISOString();
  if (
    stage.stage && diagnosticStages.has(stage.stage)
    && stage.status && ['started', 'completed', 'failed'].includes(stage.status)
  ) {
    const safeErrorCode = stage.errorCode && /^[A-Z0-9_]{1,60}$/.test(stage.errorCode)
      ? stage.errorCode
      : undefined;
    job.stage = stage.stage;
    logStage(job, stage.stage, stage.status, {
      tabId: Number.isInteger(stage.tabId) ? stage.tabId : undefined,
      elapsedMs: Number.isFinite(stage.elapsedMs) ? Math.min(Math.max(stage.elapsedMs || 0, 0), 24 * 60 * 60 * 1000) : undefined,
      errorCode: safeErrorCode,
    });
  }
}

export function receiveExtensionResult(message: ExtensionCaptureResult) {
  const job = jobs.get(message.jobId);
  if (!job || job.status !== 'PROCESSING' || activeJobId !== message.jobId) return;
  if (message.captureRequestId && message.captureRequestId !== job.captureRequestId) {
    logStage(job, 'bridge.correlation', 'failed', { errorCode: 'BRIDGE_REQUEST_MISMATCH' });
    return;
  }

    // A cancellation request takes precedence over any late Chrome result.
  if (job.cancellationRequested) {
    logStage(job, 'queue.job', 'failed', { errorCode: 'CANCELLED' });
    finish(job, 'FAILED', 'Capture request was cancelled.', 'CANCELLED');
    activeJobId = undefined;
    dispatchNext();
    return;
  }

  if (message.error) {
    const code = message.error.code && /^[A-Z0-9_]{1,60}$/.test(message.error.code)
      ? message.error.code
      : 'CAPTURE_FAILED';
    const safeMessages: Record<string, string> = {
      LOGIN_REQUIRED: 'Login is required on this website in the central Chrome profile. Sign in there and retry.',
      TARGET_MISMATCH: 'Chrome could not verify that the requested website loaded. No screenshot was returned.',
      TAB_CREATE_FAILED: 'A capture tab could not be opened in the central Chrome profile.',
      TAB_SELECTION_FAILED: 'Chrome could not inspect its open tabs.',
      TAB_LOAD_TIMEOUT: 'The selected Chrome tab did not become ready in time.',
      TAB_NOT_FOUND: 'The selected website tab is no longer available.',
      GMAIL_TAB_NOT_FOUND: 'No matching Gmail tab was found in the central Chrome profile.',
      TAB_NAVIGATION_FAILED: 'The central Chrome tab could not navigate to the requested website.',
      TAB_PREPARATION_TIMEOUT: 'Page preparation timed out in the central Chrome tab.',
      TAB_PREPARATION_FAILED: 'The central Chrome tab could not be prepared for capture.',
      DEBUGGER_ATTACH_FAILED: 'Chrome DevTools could not attach to the capture tab.',
      DEBUGGER_DETACH_FAILED: 'Chrome DevTools did not detach cleanly from the capture tab.',
      SCREENSHOT_CAPTURE_FAILED: 'Chrome DevTools could not capture the page.',
      SCREENSHOT_CAPTURE_TIMEOUT: 'Chrome did not finish capturing the screenshot in time.',
      SCREENSHOT_TOO_LARGE: 'The page is too large to capture safely.',
      SCREENSHOT_RESPONSE_NOT_RECEIVED: 'The central Chrome extension did not return the screenshot result.',
      EXTENSION_REQUEST_NOT_RECEIVED: 'The central Chrome extension did not acknowledge the capture request.',
      BRIDGE_REQUEST_TIMEOUT: 'The central Chrome capture request did not complete before its deadline.',
      CENTRAL_EXTENSION_DISCONNECTED: 'The central Chrome extension disconnected during capture.',
      TEMPORARY_TAB_CLOSE_FAILED: 'Chrome could not close the temporary capture tab.',
      CANCELLED: 'Capture request was cancelled.',
    };
    const safeMessage = safeMessages[code] || 'The central Chrome browser could not capture this website.';
    logStage(job, job.stage, 'failed', { errorCode: code });
    finish(job, 'FAILED', safeMessage, code);
  } else {
    const result = message.result;
    const match = result?.dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/);
    const maxBase64Length = Math.ceil(config.maxScreenshotBytes * 4 / 3) + 32;
    if (!result || !match || result.dataUrl.length > maxBase64Length) {
      logStage(job, 'bridge.response', 'failed', { errorCode: 'INVALID_SCREENSHOT' });
      finish(job, 'FAILED', 'Chrome returned an invalid or oversized screenshot.', 'INVALID_SCREENSHOT');
    } else if (!Number.isInteger(result.width) || result.width <= 0
      || !Number.isInteger(result.height) || result.height <= 0
      || !isValidHttpResultUrl(result.finalUrl)) {
      logStage(job, 'bridge.response', 'failed', { errorCode: 'TARGET_MISMATCH' });
      finish(job, 'FAILED', 'Chrome did not return a valid captured website result.', 'TARGET_MISMATCH');
    } else {
      const image = Buffer.from(match[1], 'base64');
      if (image.length > config.maxScreenshotBytes) {
        logStage(job, 'bridge.response', 'failed', { errorCode: 'SCREENSHOT_TOO_LARGE' });
        finish(job, 'FAILED', 'The screenshot is too large to deliver safely.', 'SCREENSHOT_TOO_LARGE');
      } else if (image.length + storedScreenshotBytes > config.captureMaxMemoryBytes) {
        logStage(job, 'bridge.response', 'failed', { errorCode: 'SCREENSHOT_STORE_FULL' });
        finish(job, 'FAILED', 'Temporary screenshot capacity is full. Please retry after earlier results expire.', 'SCREENSHOT_STORE_FULL');
      } else {
        job.image = image;
        storedScreenshotBytes += image.length;
        job.finalUrl = result.finalUrl;
        job.width = result.width;
        job.height = result.height;
        job.capturedAt = result.capturedAt;
        job.warnings = Array.isArray(result.warnings) ? result.warnings.slice(0, 10).map((warning) => String(warning).slice(0, 200)) : [];
        logStage(job, 'bridge.response', 'completed');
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
