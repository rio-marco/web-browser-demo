import { getWebsiteAuthenticationStatus } from './auth.js';
import { findBestMatchingTab, findMatchingTab } from './tabMatching.js';
import { preparePageInDocument } from './pagePreparation.js';

const APP_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://192.168.0.131:5173',
]);

const DEFAULT_CENTRAL_JOB_TIMEOUT_MS = 110000;

function createCaptureContext(job) {
  const startedAt = Date.now();
  const hasBridgeTimeout = Number.isFinite(job.timeoutMs);
  const timeoutMs = hasBridgeTimeout
    ? Math.max(1, Math.min(job.timeoutMs, DEFAULT_CENTRAL_JOB_TIMEOUT_MS))
    : DEFAULT_CENTRAL_JOB_TIMEOUT_MS;
  return {
    captureRequestId: job.captureRequestId || job.jobId,
    queueJobId: job.jobId,
    startedAt,
    deadline: startedAt + Math.max(1, timeoutMs - (hasBridgeTimeout ? 3000 : 0)),
    cleanupDeadline: startedAt + timeoutMs,
  };
}

function logCaptureStage(context, stage, status, { tabId, errorCode } = {}) {
  const logger = status === 'failed' ? console.error : console.info;
  logger('[central-capture]', {
    captureRequestId: context.captureRequestId,
    queueJobId: context.queueJobId,
    stage,
    tabId,
    elapsedMs: Date.now() - context.startedAt,
    status,
    errorCode,
  });
}

function reportStage(context, reportProgress, stage, status, progress, tabId, errorCode) {
  const stageTabId = tabId ?? context.tabId;
  logCaptureStage(context, stage, status, { tabId: stageTabId, errorCode });
  try {
    reportProgress(progress, {
      stage,
      status,
      tabId: stageTabId,
      elapsedMs: Date.now() - context.startedAt,
      errorCode,
    });
  } catch {
    // A lost bridge must not turn a diagnostic progress update into an unhandled rejection.
  }
}

function withTimeout(operation, timeoutMs, code, message) {
  let timeout;
  const operationPromise = Promise.resolve().then(operation);
  const timeoutPromise = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(Object.assign(new Error(message), { code, timeout: true })), Math.max(1, timeoutMs));
  });
  return Promise.race([operationPromise, timeoutPromise]).finally(() => clearTimeout(timeout));
}

async function runCaptureStage(context, reportProgress, {
  stage,
  progress,
  tabId,
  tabIdFromResult,
  timeoutMs,
  errorCode,
  errorMessage,
  operation,
  useCleanupDeadline = false,
}) {
  const stageStartedAt = Date.now();
  reportStage(context, reportProgress, stage, 'started', progress, tabId);
  const boundedTimeout = Math.min(
    timeoutMs,
    (useCleanupDeadline ? context.cleanupDeadline : context.deadline) - Date.now(),
  );
  if (boundedTimeout <= 0) {
    const error = Object.assign(new Error(errorMessage), { code: errorCode });
    reportStage(context, reportProgress, stage, 'failed', progress, tabId, errorCode);
    throw error;
  }
  try {
    const result = await withTimeout(operation, boundedTimeout, errorCode, errorMessage);
    const resultTabId = typeof tabIdFromResult === 'function' ? tabIdFromResult(result) : tabId;
    reportStage(context, reportProgress, stage, 'completed', progress, resultTabId);
    return result;
  } catch (error) {
    const safeCode = /^[A-Z0-9_]{1,60}$/.test(error?.code || '') ? error.code : errorCode;
    reportStage(context, reportProgress, stage, 'failed', progress, tabId, safeCode);
    throw Object.assign(new Error(errorMessage), {
      code: safeCode,
      elapsedMs: Date.now() - stageStartedAt,
      timeout: Boolean(error?.timeout),
    });
  }
}

async function inspectPage() {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const readyDeadline = Date.now() + 15000;
  while (document.readyState === 'loading' && Date.now() < readyDeadline) {
    await delay(50);
  }
  await Promise.race([
    document.fonts?.ready || Promise.resolve(),
    delay(2500),
  ]);
  await delay(350);

  return {
    url: location.href,
    title: document.title,
    width: Math.max(document.body?.scrollWidth || 0, document.documentElement?.scrollWidth || 0, window.innerWidth || 0),
    height: Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0),
    hasPassword: Boolean(document.querySelector('input[type="password"]')),
    hasEmail: Boolean(document.querySelector('input[type="email"], input[name*="email" i]')),
    gmailAppVisible: Boolean(document.querySelector('[gh="tl"], [role="main"]')),
    gmailMessageVisible: Boolean(document.querySelector('.adn, [data-legacy-message-id], [data-message-id]')),
    authenticatedIndicatorVisible: Boolean(document.querySelector(
      '[data-testid*="account" i], [aria-label*="account" i], [aria-label*="profile" i], [aria-label*="signed in" i], [data-userid], [data-account]'
    )),
    text: document.body?.innerText?.slice(0, 4000) || '',
  };
}

async function getPageInfo(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: inspectPage,
  });
  if (!results[0]?.result) throw new Error('Could not inspect the selected Chrome tab.');
  return results[0].result;
}

async function preparePage(tabId, context, reportProgress) {
  const timeoutMs = Math.min(35000, context.deadline - Date.now());
  const maxDurationMs = Math.max(100, Math.min(30000, timeoutMs - 1000));
  const results = await runCaptureStage(context, reportProgress, {
    stage: 'page.prepare',
    progress: 'Preparing expandable content, images, and page layout.',
    tabId,
    timeoutMs,
    errorCode: 'TAB_PREPARATION_TIMEOUT',
    errorMessage: 'Page preparation timed out in the central Chrome tab.',
    operation: async () => {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: preparePageInDocument,
        args: [{ maxDurationMs }],
      });
      if (!results[0]?.result?.width || !results[0]?.result?.height) {
        throw Object.assign(new Error('Could not determine the selected page dimensions.'), { code: 'TAB_PREPARATION_FAILED' });
      }
      return results;
    },
  });
  const result = results[0]?.result;
  const stats = result.stats || {};
  console.info('[website-capture] page preparation', {
    captureRequestId: context.captureRequestId,
    queueJobId: context.queueJobId,
    stage: 'page.prepare.stats',
    tabId,
    elapsedMs: Date.now() - context.startedAt,
    status: 'completed',
    detected: stats.detected,
    expanded: stats.expanded,
    skippedUnsafe: stats.skippedUnsafe,
    skippedUnsupported: stats.skippedUnsupported,
    lazyLoading: {
      scrollSteps: stats.scrollSteps,
      images: stats.images,
      imagesLoaded: stats.imagesLoaded,
      imagesFailed: stats.imagesFailed,
      imagesPending: stats.imagesPending,
      imageDecodeFailures: stats.imageDecodeFailures,
    },
    stabilized: stats.stabilized,
    timedOut: stats.timedOut,
    routeChanged: stats.routeChanged,
    durationMs: stats.durationMs,
  });
  return result;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForWebsite(tabId, job, reportProgress, context) {
  const stage = 'tab.wait';
  reportStage(context, reportProgress, stage, 'started', 'Waiting for the website to finish loading.', tabId);
  const deadline = Math.min(Date.now() + 60000, context.deadline);
  while (Date.now() < deadline) {
    if (cancelledJobs.has(job.jobId)) {
      const error = new Error('Capture request was cancelled.');
      error.code = 'CANCELLED';
      reportStage(context, reportProgress, stage, 'failed', 'Waiting for the website to finish loading.', tabId, error.code);
      throw error;
    }
    try {
      const tab = await withTimeout(
        () => chrome.tabs.get(tabId),
        Math.min(8000, context.deadline - Date.now()),
        'TAB_LOAD_TIMEOUT',
        'The central Chrome tab did not finish loading.',
      );
      const page = await withTimeout(
        () => getPageInfo(tabId),
        Math.min(20000, context.deadline - Date.now()),
        'TAB_LOAD_TIMEOUT',
        'The central Chrome tab could not be inspected while loading.',
      );
      const auth = getWebsiteAuthenticationStatus(page);
      if (auth === 'LOGIN_REQUIRED') {
        const error = new Error('The website requires login in the central Chrome profile.');
        error.code = 'LOGIN_REQUIRED';
        reportStage(context, reportProgress, stage, 'failed', 'Waiting for the website to finish loading.', tabId, error.code);
        throw error;
      }
      if (tab.status === 'complete' && documentReadyPage(page)) {
        reportStage(context, reportProgress, stage, 'completed', 'Website is ready in the central Chrome tab.', tabId);
        return page;
      }
    } catch (error) {
      if (error?.code === 'LOGIN_REQUIRED' || error?.code === 'CANCELLED') throw error;
      if (error?.timeout) {
        reportStage(context, reportProgress, stage, 'failed', 'Waiting for the website to finish loading.', tabId, error.code);
        throw Object.assign(new Error('The selected Chrome tab did not become ready in time.'), { code: error.code });
      }
      if (Date.now() >= context.deadline) break;
    }
    reportProgress('Waiting for the website to finish loading.');
    await wait(700);
  }
  const isCurrentPage = job.captureMode === 'CURRENT_PAGE';
  const error = Object.assign(new Error('The central Chrome tab did not finish loading before the capture deadline.'), {
    code: isCurrentPage ? 'TAB_LOAD_TIMEOUT' : 'TAB_NAVIGATION_FAILED',
  });
  reportStage(context, reportProgress, stage, 'failed', 'Waiting for the website to finish loading.', tabId, error.code);
  throw error;
}

function documentReadyPage(page) {
  return Boolean(page.url) && page.title !== undefined;
}

async function captureCentralWebsiteJob(job, reportProgress, context = createCaptureContext(job)) {
  let target;
  try {
    target = new URL(job.url);
  } catch {
    const error = new Error('The central server sent an invalid website URL.');
    error.code = 'TARGET_MISMATCH';
    throw error;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:' || target.username || target.password) {
    const error = new Error('The central server sent a URL that is not safe to capture.');
    error.code = 'TARGET_MISMATCH';
    throw error;
  }

  const captureMode = job.captureMode === 'CURRENT_PAGE' ? 'CURRENT_PAGE' : 'REQUESTED_URL';
  let tab = await runCaptureStage(context, reportProgress, {
    stage: 'tab.select',
    progress: 'Finding a matching website tab in the central Chrome profile.',
    timeoutMs: 10000,
    errorCode: 'TAB_SELECTION_FAILED',
    errorMessage: 'Chrome could not inspect its open tabs.',
    operation: async () => findBestMatchingTab(await chrome.tabs.query({}), target.href),
    tabIdFromResult: (selectedTab) => selectedTab?.id,
  });
  let temporary = false;
  let originalActiveTab;
  reportStage(context, reportProgress, 'tab.focus.snapshot', 'started', 'Recording the current foreground tab.');
  try {
    const activeTabsBefore = await withTimeout(
      () => chrome.tabs.query({ active: true, lastFocusedWindow: true }),
      Math.min(5000, context.deadline - Date.now()),
      'ACTIVE_TAB_QUERY_FAILED',
      'Chrome could not inspect the current foreground tab.',
    );
    originalActiveTab = activeTabsBefore[0]?.id;
    reportStage(context, reportProgress, 'tab.focus.snapshot', 'completed', 'Recording the current foreground tab.');
  } catch {
    reportStage(context, reportProgress, 'tab.focus.snapshot', 'failed', 'Recording the current foreground tab.', undefined, 'ACTIVE_TAB_QUERY_FAILED');
  }
  if (!tab) {
    let creation;
    try {
      tab = await runCaptureStage(context, reportProgress, {
        stage: 'tab.create',
        progress: 'Opening an inactive temporary capture tab.',
        timeoutMs: 10000,
        errorCode: 'TAB_CREATE_FAILED',
        errorMessage: 'Could not open an inactive capture tab in the central Chrome profile.',
        operation: async () => {
          creation = chrome.tabs.create({ url: target.href, active: false });
          const createdTab = await creation;
          if (!Number.isInteger(createdTab?.id)) {
            throw Object.assign(new Error('Chrome did not provide the temporary tab ID.'), { code: 'TAB_CREATE_FAILED' });
          }
          return createdTab;
        },
        tabIdFromResult: (createdTab) => createdTab?.id,
      });
      temporary = true;
    } catch (error) {
      if (creation && error?.timeout) {
        creation.then((lateTab) => {
          if (Number.isInteger(lateTab?.id)) chrome.tabs.remove(lateTab.id).catch(() => {});
        }).catch(() => {});
      }
      throw error;
    }
  } else {
    console.info('[central-capture]', {
      captureRequestId: context.captureRequestId,
      queueJobId: context.queueJobId,
      stage: 'tab.select.result',
      tabId: tab.id,
      host: target.hostname,
      captureMode,
      elapsedMs: Date.now() - context.startedAt,
      status: 'completed',
    });
  }
  if (!Number.isInteger(tab?.id)) {
    throw Object.assign(new Error('Chrome did not provide the selected tab ID.'), {
      code: temporary ? 'TAB_CREATE_FAILED' : 'TAB_NOT_FOUND',
    });
  }
  context.tabId = tab.id;
  const getCaptureTab = async () => {
    const currentTab = await chrome.tabs.get(tab.id);
    if (!Number.isInteger(currentTab?.id)) {
      throw Object.assign(new Error('The selected website tab is no longer available.'), { code: 'TAB_NOT_FOUND' });
    }
    return currentTab;
  };
  if (temporary) {
    console.info('[central-capture]', {
      captureRequestId: context.captureRequestId,
      queueJobId: context.queueJobId,
      stage: 'tab.create.result',
      tabId: tab.id,
      host: target.hostname,
      captureMode,
      elapsedMs: Date.now() - context.startedAt,
      status: 'completed',
    });
  }

  let captureResult;
  try {
    if (captureMode === 'REQUESTED_URL' && !temporary && tab.url !== target.href) {
      await runCaptureStage(context, reportProgress, {
        stage: 'tab.navigate',
        progress: 'Navigating the matching Chrome tab to the requested URL.',
        tabId: tab.id,
        timeoutMs: 15000,
        errorCode: 'TAB_NAVIGATION_FAILED',
        errorMessage: 'The matching Chrome tab could not navigate to the requested URL.',
        operation: () => chrome.tabs.update(tab.id, { url: target.href }),
      });
    } else if (captureMode === 'CURRENT_PAGE') {
      reportProgress('Capturing the current page in the matching Chrome tab.');
    }
    const page = await waitForWebsite(tab.id, job, reportProgress, context);
    if (cancelledJobs.has(job.jobId)) throw Object.assign(new Error('Capture request was cancelled.'), { code: 'CANCELLED' });

    const auth = getWebsiteAuthenticationStatus(page);
    if (auth === 'LOGIN_REQUIRED') throw Object.assign(new Error('The website requires login in the central Chrome profile.'), { code: 'LOGIN_REQUIRED' });

    const captureStartTab = await runCaptureStage(context, reportProgress, {
      stage: 'tab.inspect',
      progress: 'Checking the selected Chrome tab before preparation.',
      tabId: tab.id,
      timeoutMs: 8000,
      errorCode: 'TAB_NOT_FOUND',
      errorMessage: 'The selected website tab is no longer available.',
      operation: getCaptureTab,
    });
    let captureStartUrl;
    try {
      captureStartUrl = new URL(captureStartTab.url || page.url).href;
    } catch {
      throw Object.assign(new Error('Chrome could not determine the current capture tab URL.'), { code: 'TARGET_MISMATCH' });
    }
    const prepared = await preparePage(tab.id, context, reportProgress);
    if (cancelledJobs.has(job.jobId)) throw Object.assign(new Error('Capture request was cancelled.'), { code: 'CANCELLED' });
    if (prepared.stats?.routeChanged) {
      throw Object.assign(new Error('The page route changed during preparation. Retry to capture the current page safely.'), { code: 'TARGET_MISMATCH' });
    }
    const preparedTab = await runCaptureStage(context, reportProgress, {
      stage: 'tab.inspect',
      progress: 'Verifying the page route after preparation.',
      tabId: tab.id,
      timeoutMs: 8000,
      errorCode: 'TAB_NOT_FOUND',
      errorMessage: 'The selected website tab is no longer available.',
      operation: getCaptureTab,
    });
    if (preparedTab.url !== captureStartUrl) {
      throw Object.assign(new Error('The page URL changed during preparation. Retry to capture its current state.'), { code: 'TARGET_MISMATCH' });
    }

    const screenshot = await captureWithDevTools(tab.id, prepared.width, prepared.height, context, reportProgress);
    const finalTab = await runCaptureStage(context, reportProgress, {
      stage: 'tab.inspect',
      progress: 'Verifying the page route after screenshot capture.',
      tabId: tab.id,
      timeoutMs: 8000,
      errorCode: 'TAB_NOT_FOUND',
      errorMessage: 'The selected website tab is no longer available.',
      operation: getCaptureTab,
    });
    let finalUrl;
    try {
      finalUrl = new URL(finalTab.url || page.url);
    } catch {
      throw Object.assign(new Error('Chrome could not verify the captured website URL.'), { code: 'TARGET_MISMATCH' });
    }
    if (!['http:', 'https:'].includes(finalUrl.protocol)) throw Object.assign(new Error('Chrome navigated to an unsupported URL.'), { code: 'TARGET_MISMATCH' });
    if (finalUrl.href !== captureStartUrl) {
      throw Object.assign(new Error('The page changed while Chrome was capturing it. Retry to capture its current state.'), { code: 'TARGET_MISMATCH' });
    }
    captureResult = {
      dataUrl: `data:image/png;base64,${screenshot.data}`,
      width: screenshot.width,
      height: screenshot.height,
      finalUrl: finalUrl.href,
      capturedAt: new Date().toISOString(),
      warnings: [...prepared.warnings, ...(auth === 'UNKNOWN' ? ['Login status could not be verified; the page was captured according to the configured policy.'] : [])],
    };
    return captureResult;
  } finally {
    if (temporary && Number.isInteger(tab?.id)) {
      try {
        await runCaptureStage(context, reportProgress, {
          stage: 'tab.close',
          progress: 'Closing the temporary capture tab.',
          tabId: tab.id,
          timeoutMs: 5000,
          errorCode: 'TEMPORARY_TAB_CLOSE_FAILED',
          errorMessage: 'Chrome could not close the temporary capture tab.',
          useCleanupDeadline: true,
          operation: () => chrome.tabs.remove(tab.id),
        });
      } catch {
        if (captureResult) {
          captureResult.warnings.push('Chrome could not confirm that the temporary capture tab was closed.');
        }
      }
    }
    if (originalActiveTab !== undefined) {
      try {
        const activeTabs = await withTimeout(
          () => chrome.tabs.query({ active: true, lastFocusedWindow: true }),
          Math.min(3000, context.deadline - Date.now()),
          'ACTIVE_TAB_QUERY_FAILED',
          'Chrome could not inspect the foreground tab after capture.',
        );
        const currentActiveTab = activeTabs[0]?.id;
        if (currentActiveTab !== undefined && currentActiveTab !== originalActiveTab) {
          console.warn('[central-capture]', {
            captureRequestId: context.captureRequestId,
            queueJobId: context.queueJobId,
            stage: 'tab.focus.verify',
            tabId: currentActiveTab,
            elapsedMs: Date.now() - context.startedAt,
            status: 'failed',
            errorCode: 'FOREGROUND_TAB_CHANGED',
          });
        }
      } catch {
        // Focus inspection is diagnostic only; capture never activates or restores a tab.
      }
    }
  }
}

const SCREENSHOT_MAX_WIDTH_PX = 8000;
const SCREENSHOT_MAX_HEIGHT_PX = 40000;
const SCREENSHOT_MAX_TOTAL_PIXELS = 36_000_000;
const SCREENSHOT_MAX_TILES = 40;
const SCREENSHOT_MIN_TILE_HEIGHT_PX = 256;
const SCREENSHOT_TILE_TIMEOUT_MS = 15000;
const SCREENSHOT_CAPTURE_TIMEOUT_MS = 90000;
const SCREENSHOT_STITCH_TIMEOUT_MS = 15000;
const SCREENSHOT_SCROLL_SETTLE_MS = 250;
const SCREENSHOT_SCROLL_TIMEOUT_MS = 5000;

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function blobToDataUrl(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function getScreenshotLayout(layoutMetrics, fallbackWidth, fallbackHeight) {
  if (!layoutMetrics || typeof layoutMetrics !== 'object') {
    throw Object.assign(new Error('Chrome DevTools returned invalid page dimensions.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  const contentSize = layoutMetrics.cssContentSize || layoutMetrics.contentSize;
  const visualViewport = layoutMetrics.cssVisualViewport || layoutMetrics.visualViewport || {};
  const layoutViewport = layoutMetrics.cssLayoutViewport || layoutMetrics.layoutViewport || {};
  const captureWidth = Math.ceil(contentSize?.width || layoutViewport.clientWidth || fallbackWidth);
  const captureHeight = Math.ceil(contentSize?.height || fallbackHeight);
  const viewportWidth = Math.max(1, Math.ceil(visualViewport.clientWidth || layoutViewport.clientWidth || captureWidth || 1));
  const viewportHeight = Math.max(1, Math.ceil(visualViewport.clientHeight || layoutViewport.clientHeight || 1024));
  const deviceScaleFactor = Number.isFinite(layoutMetrics.deviceScaleFactor) && layoutMetrics.deviceScaleFactor > 0
    ? layoutMetrics.deviceScaleFactor
    : 1;
  if (!captureWidth || !captureHeight) {
    throw Object.assign(new Error('Chrome DevTools could not determine the full-page dimensions.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  return { captureWidth, captureHeight, viewportWidth, viewportHeight, deviceScaleFactor };
}

function planScreenshotTiles({ captureWidth, captureHeight, viewportHeight }) {
  if (captureWidth > SCREENSHOT_MAX_WIDTH_PX || captureHeight > SCREENSHOT_MAX_HEIGHT_PX) {
    throw Object.assign(new Error(`Page dimensions ${captureWidth}x${captureHeight} exceed the capture limit.`), { code: 'SCREENSHOT_TOO_LARGE' });
  }
  const totalPixels = captureWidth * captureHeight;
  if (totalPixels > SCREENSHOT_MAX_TOTAL_PIXELS) {
    throw Object.assign(new Error(`Page area ${captureWidth}x${captureHeight} exceeds the capture limit.`), { code: 'SCREENSHOT_TOO_LARGE' });
  }
  const tileHeight = Math.max(SCREENSHOT_MIN_TILE_HEIGHT_PX, viewportHeight);
  const tileCount = Math.ceil(captureHeight / tileHeight);
  if (tileCount > SCREENSHOT_MAX_TILES) {
    throw Object.assign(new Error(`Page requires ${tileCount} tiles, which exceeds the capture limit.`), { code: 'SCREENSHOT_TOO_LARGE' });
  }
  const positions = [];
  for (let y = 0; y < captureHeight; y += tileHeight) {
    const nextY = Math.min(y, Math.max(0, captureHeight - tileHeight));
    if (positions.length === 0 || positions[positions.length - 1] !== nextY) positions.push(nextY);
    if (nextY + tileHeight >= captureHeight) break;
  }
  // Ensure final bottom is included (for partial last viewport).
  const last = Math.max(0, captureHeight - tileHeight);
  if (!positions.includes(last)) positions.push(last);
  const unique = [...new Set(positions)].sort((a, b) => a - b).slice(0, SCREENSHOT_MAX_TILES);
  const tiles = unique.map((y, index) => ({
    index,
    x: 0,
    y,
    width: captureWidth,
    height: Math.min(tileHeight, captureHeight - y),
    total: unique.length,
  }));
  return { tileHeight, tileCount: tiles.length, totalPixels, tiles };
}

async function evaluateInTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return results[0]?.result;
}

async function getCaptureWindowState(tabId) {
  return evaluateInTab(tabId, () => ({
    url: location.href,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewportWidth: window.innerWidth || 0,
    viewportHeight: window.innerHeight || 0,
    pageWidth: Math.max(document.body?.scrollWidth || 0, document.documentElement?.scrollWidth || 0, window.innerWidth || 0),
    pageHeight: Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0, window.innerHeight || 0),
    devicePixelRatio: window.devicePixelRatio || 1,
  }));
}

async function scrollCaptureViewport(tabId, y) {
  return evaluateInTab(tabId, async (targetY, settleMs) => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const before = { scrollX: window.scrollX, scrollY: window.scrollY, url: location.href };
    window.scrollTo({ left: 0, top: targetY, behavior: 'instant' });
    const started = Date.now();
    let lastY = window.scrollY;
    let stable = 0;
    while (Date.now() - started < 1200 && stable < 2) {
      await delay(80);
      const currentY = window.scrollY;
      stable = Math.abs(currentY - lastY) < 1 ? stable + 1 : 0;
      lastY = currentY;
    }
    await delay(settleMs);
    await Promise.race([document.fonts?.ready || Promise.resolve(), delay(250)]);
    return {
      url: location.href,
      requestedY: targetY,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      viewportWidth: window.innerWidth || 0,
      viewportHeight: window.innerHeight || 0,
      pageWidth: Math.max(document.body?.scrollWidth || 0, document.documentElement?.scrollWidth || 0, window.innerWidth || 0),
      pageHeight: Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0, window.innerHeight || 0),
      devicePixelRatio: window.devicePixelRatio || 1,
      moved: Math.abs((window.scrollY || 0) - (before.scrollY || 0)) > 0 || Math.abs((window.scrollY || 0) - targetY) < 2,
    };
  }, [y, SCREENSHOT_SCROLL_SETTLE_MS]);
}

async function restoreCaptureViewport(tabId, scroll) {
  return evaluateInTab(tabId, (original) => {
    window.scrollTo({ left: original.scrollX || 0, top: original.scrollY || 0, behavior: 'instant' });
    return {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      url: location.href,
    };
  }, [scroll]);
}

async function captureScreenshotTile(target, context) {
  const timeoutMs = Math.max(1, Math.min(SCREENSHOT_TILE_TIMEOUT_MS, context.deadline - Date.now()));
  if (timeoutMs <= 1) {
    throw Object.assign(new Error('Chrome did not finish capturing the screenshot in time.'), { code: 'SCREENSHOT_CAPTURE_TIMEOUT', timeout: true });
  }
  const startedAt = Date.now();
  let captured;
  try {
    captured = await withTimeout(
      () => chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      }),
      timeoutMs,
      'SCREENSHOT_CAPTURE_TIMEOUT',
      'Chrome did not finish capturing the screenshot tile in time.',
    );
  } catch (error) {
    if (error?.code === 'SCREENSHOT_CAPTURE_TIMEOUT' || error?.timeout) throw error;
    throw Object.assign(new Error('Chrome DevTools could not capture the visible viewport.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  if (!captured?.data) {
    throw Object.assign(new Error('Chrome DevTools returned no screenshot data.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  return { bytes: base64ToUint8Array(captured.data), durationMs: Date.now() - startedAt };
}

async function stitchScreenshotTiles(tiles, captureWidth, captureHeight, context) {
  if (typeof OffscreenCanvas === 'undefined') {
    throw Object.assign(new Error('OffscreenCanvas is unavailable for stitched screenshot capture.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  const canvas = new OffscreenCanvas(captureWidth, captureHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw Object.assign(new Error('A canvas context could not be created for stitched screenshot capture.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  if (typeof ctx.fillRect === 'function') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, captureWidth, captureHeight);
  }
  let coveredBottom = 0;
  for (const tile of tiles) {
    const remaining = Math.max(1, Math.min(SCREENSHOT_STITCH_TIMEOUT_MS, context.deadline - Date.now()));
    const bitmap = await withTimeout(
      () => createImageBitmap(new Blob([tile.bytes], { type: 'image/png' })),
      remaining,
      'SCREENSHOT_CAPTURE_TIMEOUT',
      'Screenshot tile decoding timed out.',
    );
    try {
      const expectedWidth = tile.expectedBitmapWidth;
      const expectedHeight = tile.expectedBitmapHeight;
      if (bitmap.width !== expectedWidth || bitmap.height !== expectedHeight) {
        throw Object.assign(
          new Error(`Screenshot tile ${tile.index + 1}/${tile.total} dimensions ${bitmap.width}x${bitmap.height} did not match expected ${expectedWidth}x${expectedHeight}.`),
          { code: 'SCREENSHOT_CAPTURE_FAILED' },
        );
      }
      const drawY = Math.max(0, Number(tile.actualScrollY ?? tile.y) || 0);
      const sourceHeightPx = Math.max(0, Math.min(bitmap.height, Math.round((captureHeight - drawY) * (tile.deviceScaleFactor || 1))));
      const sourceWidthPx = Math.max(0, Math.min(bitmap.width, Math.round(captureWidth * (tile.deviceScaleFactor || 1))));
      if (!sourceHeightPx || !sourceWidthPx) {
        throw Object.assign(new Error(`Screenshot tile ${tile.index + 1}/${tile.total} produced no usable pixels.`), { code: 'SCREENSHOT_CAPTURE_FAILED' });
      }
      const destWidth = sourceWidthPx / (tile.deviceScaleFactor || 1);
      const destHeight = sourceHeightPx / (tile.deviceScaleFactor || 1);
      ctx.drawImage(bitmap, 0, 0, sourceWidthPx, sourceHeightPx, 0, drawY, destWidth, destHeight);
      coveredBottom = Math.max(coveredBottom, drawY + destHeight);
    } finally {
      bitmap.close?.();
    }
  }
  if (coveredBottom + 1 < captureHeight) {
    throw Object.assign(new Error('Screenshot tiles did not cover the full page height.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
  }
  const blob = await withTimeout(
    () => canvas.convertToBlob({ type: 'image/png' }),
    Math.max(1, Math.min(SCREENSHOT_STITCH_TIMEOUT_MS, context.deadline - Date.now())),
    'SCREENSHOT_CAPTURE_TIMEOUT',
    'Encoding the stitched screenshot timed out.',
  );
  const data = await blobToDataUrl(blob);
  return { data, byteSize: blob.size };
}

async function captureWithDevTools(tabId, width, height, context, reportProgress) {
  const target = { tabId };
  let attachPromise;
  let originalScroll;
  let currentUrl;
  try {
    await runCaptureStage(context, reportProgress, {
      stage: 'debugger.attach',
      progress: 'Attaching Chrome DevTools to the selected tab.',
      tabId,
      timeoutMs: 15000,
      errorCode: 'DEBUGGER_ATTACH_FAILED',
      errorMessage: 'Chrome DevTools could not attach to the capture tab.',
      operation: () => {
        attachPromise = chrome.debugger.attach(target, '1.3');
        return attachPromise;
      },
    });
  } catch (error) {
    if (error?.timeout && attachPromise) {
      attachPromise.then(() => chrome.debugger.detach(target).catch(() => {})).catch(() => {});
    }
    throw error;
  }
  let captureFailed = false;
  try {
    await runCaptureStage(context, reportProgress, {
      stage: 'debugger.enable',
      progress: 'Enabling Chrome page capture.',
      tabId,
      timeoutMs: 10000,
      errorCode: 'DEBUGGER_ATTACH_FAILED',
      errorMessage: 'Chrome DevTools could not enable page capture.',
      operation: () => chrome.debugger.sendCommand(target, 'Page.enable'),
    });

    const dimensions = await runCaptureStage(context, reportProgress, {
      stage: 'screenshot.metrics',
      progress: 'Measuring the full page for screenshot capture.',
      tabId,
      timeoutMs: 10000,
      errorCode: 'SCREENSHOT_CAPTURE_FAILED',
      errorMessage: 'Chrome DevTools could not measure the page for capture.',
      operation: async () => {
        const layoutMetrics = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
        const layout = getScreenshotLayout(layoutMetrics, width, height);
        const windowState = await withTimeout(
          () => getCaptureWindowState(tabId),
          5000,
          'SCREENSHOT_CAPTURE_FAILED',
          'Chrome could not read the capture tab scroll position.',
        );
        originalScroll = { scrollX: windowState.scrollX || 0, scrollY: windowState.scrollY || 0 };
        currentUrl = windowState.url;
        const effectiveLayout = {
          ...layout,
          captureWidth: Math.max(layout.captureWidth, Math.ceil(windowState.pageWidth || 0)),
          captureHeight: Math.max(layout.captureHeight, Math.ceil(windowState.pageHeight || 0)),
          viewportWidth: Math.max(1, Math.ceil(windowState.viewportWidth || layout.viewportWidth)),
          viewportHeight: Math.max(1, Math.ceil(windowState.viewportHeight || layout.viewportHeight)),
          deviceScaleFactor: Number.isFinite(windowState.devicePixelRatio) && windowState.devicePixelRatio > 0
            ? windowState.devicePixelRatio
            : layout.deviceScaleFactor,
        };
        const plan = planScreenshotTiles(effectiveLayout);
        console.info('[central-capture]', {
          captureRequestId: context.captureRequestId,
          queueJobId: context.queueJobId,
          stage: 'screenshot.plan',
          tabId,
          elapsedMs: Date.now() - context.startedAt,
          status: 'completed',
          captureStrategy: 'viewport-scroll-stitch',
          width: effectiveLayout.captureWidth,
          height: effectiveLayout.captureHeight,
          viewportWidth: effectiveLayout.viewportWidth,
          viewportHeight: effectiveLayout.viewportHeight,
          deviceScaleFactor: effectiveLayout.deviceScaleFactor,
          tileCount: plan.tileCount,
          tileHeight: plan.tileHeight,
          totalPixels: plan.totalPixels,
          originalScrollY: originalScroll.scrollY,
        });
        return { ...effectiveLayout, ...plan };
      },
    });

    const screenshot = await runCaptureStage(context, reportProgress, {
      stage: 'screenshot.capture',
      progress: `Capturing the full page in ${dimensions.tileCount} viewport tile(s).`,
      tabId,
      timeoutMs: Math.min(SCREENSHOT_CAPTURE_TIMEOUT_MS, Math.max(1, context.deadline - Date.now())),
      errorCode: 'SCREENSHOT_CAPTURE_TIMEOUT',
      errorMessage: 'Chrome did not finish capturing the screenshot in time.',
      operation: async () => {
        const tileResults = [];
        for (const tile of dimensions.tiles) {
          if (cancelledJobs.has(context.queueJobId)) {
            throw Object.assign(new Error('Capture request was cancelled.'), { code: 'CANCELLED' });
          }
          if (context.deadline - Date.now() <= 0) {
            throw Object.assign(new Error('Chrome did not finish capturing the screenshot in time.'), { code: 'SCREENSHOT_CAPTURE_TIMEOUT', timeout: true });
          }
          reportProgress(`Capturing screenshot tile ${tile.index + 1}/${tile.total}.`, {
            stage: 'screenshot.capture.tile',
            status: 'started',
            tabId,
            elapsedMs: Date.now() - context.startedAt,
            tileIndex: tile.index + 1,
            tileCount: tile.total,
            scrollY: tile.y,
            tileHeight: tile.height,
          });

          const startedAt = Date.now();
          try {
            const scrollState = await withTimeout(
              () => scrollCaptureViewport(tabId, tile.y),
              Math.max(1, Math.min(SCREENSHOT_SCROLL_TIMEOUT_MS, context.deadline - Date.now())),
              'SCREENSHOT_CAPTURE_TIMEOUT',
              'Scrolling the page for screenshot capture timed out.',
            );
            currentUrl = scrollState.url || currentUrl;
            if (currentUrl && scrollState.url && scrollState.url !== currentUrl) {
              throw Object.assign(new Error('The page route changed during screenshot capture.'), { code: 'TARGET_MISMATCH' });
            }
            if (scrollState.pageHeight !== dimensions.captureHeight || scrollState.pageWidth !== dimensions.captureWidth) {
              throw Object.assign(new Error('The page size changed during screenshot capture.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
            }

            const result = await captureScreenshotTile(target, context);
            const viewportWidth = Math.max(1, Math.ceil(scrollState.viewportWidth || dimensions.viewportWidth));
            const viewportHeight = Math.max(1, Math.ceil(scrollState.viewportHeight || dimensions.viewportHeight));
            const deviceScaleFactor = Number.isFinite(scrollState.devicePixelRatio) && scrollState.devicePixelRatio > 0
              ? scrollState.devicePixelRatio
              : dimensions.deviceScaleFactor;
            const expectedBitmapWidth = Math.round(viewportWidth * deviceScaleFactor);
            const expectedBitmapHeight = Math.round(viewportHeight * deviceScaleFactor);

            tileResults.push({
              ...tile,
              ...result,
              actualScrollY: scrollState.scrollY,
              viewportWidth,
              viewportHeight,
              deviceScaleFactor,
              expectedBitmapWidth,
              expectedBitmapHeight,
            });
            console.info('[central-capture]', {
              captureRequestId: context.captureRequestId,
              queueJobId: context.queueJobId,
              stage: 'screenshot.capture.tile',
              tabId,
              elapsedMs: Date.now() - context.startedAt,
              status: 'completed',
              tileIndex: tile.index + 1,
              tileCount: tile.total,
              requestedScrollY: tile.y,
              actualScrollY: scrollState.scrollY,
              viewportWidth,
              viewportHeight,
              devicePixelRatio: deviceScaleFactor,
              expectedBitmapWidth,
              expectedBitmapHeight,
              tileDurationMs: result.durationMs,
            });
          } catch (error) {
            const safeCode = /^[A-Z0-9_]{1,60}$/.test(error?.code || '') ? error.code : 'SCREENSHOT_CAPTURE_FAILED';
            console.error('[central-capture]', {
              captureRequestId: context.captureRequestId,
              queueJobId: context.queueJobId,
              stage: 'screenshot.capture.tile',
              tabId,
              elapsedMs: Date.now() - context.startedAt,
              status: 'failed',
              errorCode: safeCode,
              tileIndex: tile.index + 1,
              tileCount: tile.total,
              requestedScrollY: tile.y,
              tileHeight: tile.height,
              tileDurationMs: Date.now() - startedAt,
            });
            throw error;
          }
        }

        const stitchStartedAt = Date.now();
        let stitched;
        try {
          stitched = await stitchScreenshotTiles(tileResults, dimensions.captureWidth, dimensions.captureHeight, context);
        } catch (e) {
          if (e?.code && /^[A-Z0-9_]{1,60}$/.test(e.code)) throw e;
          throw Object.assign(new Error('Chrome could not assemble the final screenshot.'), { code: 'SCREENSHOT_CAPTURE_FAILED' });
        }
        console.info('[central-capture]', {
          captureRequestId: context.captureRequestId,
          queueJobId: context.queueJobId,
          stage: 'screenshot.stitch',
          tabId,
          elapsedMs: Date.now() - context.startedAt,
          status: 'completed',
          captureStrategy: 'viewport-scroll-stitch',
          width: dimensions.captureWidth,
          height: dimensions.captureHeight,
          tileCount: dimensions.tileCount,
          stitchDurationMs: Date.now() - stitchStartedAt,
          pngByteSize: stitched.byteSize,
        });
        return stitched;
      },
    });

    return { data: screenshot.data, width: dimensions.captureWidth, height: dimensions.captureHeight };
  } catch (error) {
    captureFailed = true;
    throw error;
  } finally {
    if (originalScroll) {
      try {
        await withTimeout(
          () => restoreCaptureViewport(tabId, originalScroll),
          3000,
          'SCREENSHOT_RESTORE_FAILED',
          'Chrome could not restore the original scroll position.',
        );
        console.info('[central-capture]', {
          captureRequestId: context.captureRequestId,
          queueJobId: context.queueJobId,
          stage: 'screenshot.restore',
          tabId,
          elapsedMs: Date.now() - context.startedAt,
          status: 'completed',
          scrollY: originalScroll.scrollY,
        });
      } catch (restoreError) {
        console.warn('[central-capture]', {
          captureRequestId: context.captureRequestId,
          queueJobId: context.queueJobId,
          stage: 'screenshot.restore',
          tabId,
          elapsedMs: Date.now() - context.startedAt,
          status: 'failed',
          errorCode: restoreError?.code || 'SCREENSHOT_RESTORE_FAILED',
        });
      }
    }
    await runCaptureStage(context, reportProgress, {
      stage: 'debugger.detach',
      progress: 'Detaching Chrome DevTools from the capture tab.',
      tabId,
      timeoutMs: 3000,
      errorCode: 'DEBUGGER_DETACH_FAILED',
      errorMessage: 'Chrome DevTools could not detach from the capture tab.',
      useCleanupDeadline: true,
      operation: () => chrome.debugger.detach(target),
    }).catch((error) => {
      if (!captureFailed) throw error;
    });
  }
}

async function captureTab(tabId, sourceUrl) {
  const context = createCaptureContext({ jobId: 'direct-tab-capture', timeoutMs: DEFAULT_CENTRAL_JOB_TIMEOUT_MS });
  const reportProgress = () => {};
  const tab = await runCaptureStage(context, reportProgress, {
    stage: 'tab.inspect',
    progress: 'Checking the selected Chrome tab.',
    tabId,
    timeoutMs: 8000,
    errorCode: 'TAB_NOT_FOUND',
    errorMessage: 'The selected website tab is no longer available.',
    operation: () => chrome.tabs.get(tabId),
  });
  if (!Number.isInteger(tab.id) || !/^https?:\/\//i.test(tab.url || '')) {
    throw Object.assign(new Error('The matching Chrome webpage tab is no longer available.'), { code: 'TAB_NOT_FOUND' });
  }

  const page = await getPageInfo(tabId);
  const auth = getWebsiteAuthenticationStatus(page);
  if (auth === 'LOGIN_REQUIRED') {
    const error = new Error('Login is required on this website in the central Chrome profile.');
    error.code = 'LOGIN_REQUIRED';
    throw error;
  }

  const prepared = await preparePage(tabId, context, reportProgress);
  const screenshot = await captureWithDevTools(tabId, prepared.width, prepared.height, context, reportProgress);
  const currentTab = await chrome.tabs.get(tabId);
  return {
    tabId,
    dataUrl: `data:image/png;base64,${screenshot.data}`,
    width: screenshot.width,
    height: screenshot.height,
    sourceUrl,
    finalUrl: currentTab.url || page.url,
    capturedAt: new Date().toISOString(),
    warnings: [
      ...prepared.warnings,
      ...(auth === 'UNKNOWN' ? ['Login status could not be verified; capture proceeded without assuming authentication.'] : []),
    ],
  };
}

export async function handleMessage(message) {
  if (message.type === 'PING') return { ready: true };
  if (message.type === 'CAPTURE_URL') {
    if (typeof message.url !== 'string') throw new Error('Enter a website URL to capture.');
    return enqueueCapture(async () => {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const tab = findMatchingTab(tabs, message.url);
      return captureTab(tab.id, new URL(message.url).href);
    });
  }
  if (message.type === 'REFRESH_TAB') {
    if (!Number.isInteger(message.tabId)) throw new Error('The screenshot tab is no longer available.');
    return enqueueCapture(async () => {
      const tab = await chrome.tabs.get(message.tabId);
      return captureTab(tab.id, tab.url);
    });
  }
  throw new Error('Unsupported extension request.');
}

const cancelledJobs = new Set();
let centralSocket;
let captureQueue = Promise.resolve();

function enqueueCapture(task) {
  const taskResult = captureQueue.then(task, task);
  captureQueue = taskResult.catch(() => {});
  return taskResult;
}

export async function executeCentralCaptureJob(job, sendMessage) {
  const context = createCaptureContext(job);
  const reportProgress = (progress, diagnostic = {}) => sendMessage({
    type: 'JOB_PROGRESS',
    jobId: job.jobId,
    captureRequestId: context.captureRequestId,
    progress,
    ...diagnostic,
  });
  reportStage(context, reportProgress, 'extension.queue', 'completed', 'Central extension started the capture request.');
  let response;
  if (cancelledJobs.has(job.jobId)) {
    cancelledJobs.delete(job.jobId);
    response = { error: { code: 'CANCELLED' } };
  } else {
    try {
      const result = await captureCentralWebsiteJob(job, reportProgress, context);
      response = cancelledJobs.has(job.jobId)
        ? { error: { code: 'CANCELLED' } }
        : { result };
    } catch (error) {
      response = {
        error: {
          code: /^[A-Z0-9_]{1,60}$/.test(error?.code || '') ? error.code : 'CAPTURE_FAILED',
        },
      };
    }
  }
  reportStage(context, reportProgress, 'bridge.response', 'started', 'Returning the capture result to the central server.');
  try {
    sendMessage({
      type: 'JOB_RESULT',
      jobId: job.jobId,
      captureRequestId: context.captureRequestId,
      ...response,
    });
    logCaptureStage(context, 'bridge.response', 'completed');
  } catch {
    logCaptureStage(context, 'bridge.response', 'failed', { errorCode: 'SCREENSHOT_RESPONSE_NOT_RECEIVED' });
  }
  cancelledJobs.delete(job.jobId);
}

export function handleBridgeMessage(message, sendMessage) {
  if (message.type === 'CANCEL_JOB' && typeof message.jobId === 'string') {
    cancelledJobs.add(message.jobId);
    return;
  }
  if (message.type !== 'CAPTURE_JOB' || typeof message.jobId !== 'string') return;
  const context = createCaptureContext(message);
  reportStage(context, (progress, details) => sendMessage({
    type: 'JOB_PROGRESS',
    jobId: message.jobId,
    captureRequestId: context.captureRequestId,
    progress,
    ...details,
  }), 'extension.receive', 'completed', 'Central extension received the capture request.');
  reportStage(context, (progress, details) => sendMessage({
    type: 'JOB_PROGRESS',
    jobId: message.jobId,
    captureRequestId: context.captureRequestId,
    progress,
    ...details,
  }), 'extension.queue', 'started', 'Waiting for the extension capture queue.');
  try {
    sendMessage({
      type: 'JOB_RECEIVED',
      jobId: message.jobId,
      captureRequestId: context.captureRequestId,
    });
  } catch {
    logCaptureStage(context, 'extension.receive', 'failed', { errorCode: 'BRIDGE_ACK_FAILED' });
    return;
  }
  enqueueCapture(() => executeCentralCaptureJob(message, sendMessage));
}

export function connectCentralBridge() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local || centralSocket) return;
  withTimeout(
    () => chrome.storage.local.get(['bridgeUrl', 'bridgeToken']),
    5000,
    'BRIDGE_CONFIG_TIMEOUT',
    'The extension bridge configuration could not be read.',
  ).then(({ bridgeUrl, bridgeToken }) => {
    if (!bridgeUrl || !bridgeToken || centralSocket) return;
    let parsed;
    try {
      parsed = new URL(bridgeUrl);
    } catch {
      return;
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || !['ws:', 'wss:'].includes(parsed.protocol)) return;

    const bridgeStartedAt = Date.now();
    console.info('[central-capture]', {
      captureRequestId: undefined,
      queueJobId: undefined,
      stage: 'bridge.connect',
      elapsedMs: Date.now() - bridgeStartedAt,
      status: 'started',
    });
    const socket = new WebSocket(parsed.href);
    centralSocket = socket;
    let heartbeat;
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'AUTH', token: bridgeToken }));
      console.info('[central-capture]', {
        captureRequestId: undefined,
        queueJobId: undefined,
        stage: 'bridge.connect',
        elapsedMs: Date.now() - bridgeStartedAt,
        status: 'completed',
      });
      heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'PING' }));
      }, 20000);
    });
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === 'BRIDGE_READY') {
        socket.send(JSON.stringify({ type: 'PING' }));
        return;
      }
      if (message.type === 'PONG') return;
      handleBridgeMessage(message, (outgoing) => {
        if (socket.readyState !== WebSocket.OPEN) {
          throw Object.assign(new Error('The central bridge is not open.'), { code: 'BRIDGE_NOT_OPEN' });
        }
        socket.send(JSON.stringify(outgoing));
      });
    });
    socket.addEventListener('close', () => {
      clearInterval(heartbeat);
      if (centralSocket === socket) centralSocket = undefined;
      console.warn('[central-capture]', {
        captureRequestId: undefined,
        queueJobId: undefined,
        stage: 'bridge.connect',
        elapsedMs: Date.now() - bridgeStartedAt,
        status: 'failed',
        errorCode: 'CENTRAL_EXTENSION_DISCONNECTED',
      });
      const reconnectTimer = setTimeout(connectCentralBridge, 3000);
      reconnectTimer.unref?.();
    });
    socket.addEventListener('error', () => socket.close());
  }).catch(() => {
    console.error('[central-capture]', {
      captureRequestId: undefined,
      queueJobId: undefined,
      stage: 'bridge.connect',
      elapsedMs: 0,
      status: 'failed',
      errorCode: 'BRIDGE_CONNECTION_FAILED',
    });
    const reconnectTimer = setTimeout(connectCentralBridge, 3000);
    reconnectTimer.unref?.();
  });
}

chrome.runtime.onMessage.addListener((message, sender) => {
  let senderOrigin;
  try {
    senderOrigin = new URL(sender.url || '').origin;
  } catch {
    return false;
  }
  if (!APP_ORIGINS.has(senderOrigin) || message?.channel !== 'website-screenshot-app') return false;

  return handleMessage(message).then(
    (result) => ({ ok: true, result }),
    (error) => ({
      ok: false,
      error: {
        code: error?.code || 'EXTENSION_ERROR',
        message: error?.message || 'Chrome extension request failed.',
      },
    }),
  );
});

if (typeof chrome !== 'undefined') {
  chrome.runtime.onStartup?.addListener(connectCentralBridge);
  chrome.runtime.onInstalled?.addListener(connectCentralBridge);
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && (changes.bridgeUrl || changes.bridgeToken)) {
      centralSocket?.close();
      centralSocket = undefined;
      connectCentralBridge();
    }
  });
  connectCentralBridge();
}
