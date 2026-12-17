import { getWebsiteAuthenticationStatus } from './auth.js';
import { findBestMatchingTab, findMatchingTab } from './tabMatching.js';

const APP_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://192.168.0.131:5173',
]);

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

async function preparePage(tabId, { skipExpansion = false } = {}) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (skipExpansion) => {
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const dangerous = /delete|remove|cancel|close|sign out|log out|logout|submit|send|pay|purchase|buy|checkout|confirm|approve|reject|decline|unsubscribe/i;
      const expandish = /expand|show more|details|open|view more|see more|read more|disclosure|accordion|toggle/i;
      const selectors = 'button, [role="button"], summary, [aria-expanded], a[role="button"]';
      const maxExpandAttempts = 40;
      const maxPageHeight = 40000;
      const started = Date.now();
      const warnings = [];
      let expanded = 0;

      const labelOf = (element) => {
        const node = element;
        return [node.innerText, node.getAttribute('aria-label'), node.getAttribute('title'), node.getAttribute('aria-controls')]
          .filter(Boolean)
          .join(' ')
          .trim();
      };
      const isVisible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };

      for (const details of (skipExpansion ? [] : Array.from(document.querySelectorAll('details:not([open])')).slice(0, maxExpandAttempts))) {
        const label = labelOf(details.querySelector('summary') || details);
        if (!dangerous.test(label)) {
          details.open = true;
          expanded += 1;
        }
      }

      for (const element of (skipExpansion ? [] : Array.from(document.querySelectorAll(selectors)))) {
        if (expanded >= maxExpandAttempts) break;
        if (!(element instanceof HTMLElement) || !isVisible(element) || element.isContentEditable) continue;
        if (element.closest('input, textarea, select, form [type="submit"]')) continue;
        const label = labelOf(element);
        if (dangerous.test(label) || element.getAttribute('aria-expanded') === 'true') continue;
        const className = String(element.className || '').toLowerCase();
        const data = JSON.stringify(element.dataset || {}).toLowerCase();
        const likelyExpandable = element.getAttribute('aria-expanded') === 'false'
          || element.tagName.toLowerCase() === 'summary'
          || (Boolean(element.getAttribute('aria-controls')) && /collapse|accordion|expand|section/i.test(element.getAttribute('aria-controls')))
          || expandish.test(label)
          || /accordion|collapse|expand|toggle/i.test(className)
          || /accordion|collapse|expand|toggle/i.test(data);
        if (!likelyExpandable) continue;

        if (element.tagName.toLowerCase() === 'a') {
          const href = element.getAttribute('href') || '';
          if (href && !href.startsWith('#') && !href.startsWith('javascript:')) continue;
        }

        element.scrollIntoView({ block: 'center' });
        await delay(80);
        element.click();
        expanded += 1;
        await delay(120);
      }

      await Promise.race([
        document.fonts?.ready || Promise.resolve(),
        delay(3000),
      ]);

      const getPageHeight = () => Math.max(
        document.body?.scrollHeight || 0,
        document.documentElement?.scrollHeight || 0,
      );
      const viewportHeight = window.innerHeight || 900;
      const step = Math.max(400, Math.floor(viewportHeight * 0.8));
      let y = 0;
      while (Date.now() - started < 20000 && y < Math.min(getPageHeight(), maxPageHeight)) {
        window.scrollTo(0, y);
        await delay(120);
        y += step;
      }
      if (getPageHeight() > maxPageHeight) warnings.push(`Page exceeds the ${maxPageHeight}px preparation limit; the screenshot may be clipped.`);

      const imageDeadline = Date.now() + 8000;
      const images = Array.from(document.images);
      for (const image of images) {
        if (Date.now() >= imageDeadline) break;
        if (image.loading === 'lazy') image.loading = 'eager';
        if (!image.complete) {
          await Promise.race([
            new Promise((resolve) => {
              image.addEventListener('load', resolve, { once: true });
              image.addEventListener('error', resolve, { once: true });
            }),
            delay(Math.min(1200, Math.max(0, imageDeadline - Date.now()))),
          ]);
        }
        if (typeof image.decode === 'function') {
          await image.decode().catch(() => {});
        }
      }
      const pendingImages = images.filter((image) => image.currentSrc && !image.complete).length;
      if (pendingImages) warnings.push(`${pendingImages} image(s) were still loading at capture time.`);

      let previousHeight = getPageHeight();
      let stable = false;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await delay(350);
        const currentHeight = getPageHeight();
        if (Math.abs(currentHeight - previousHeight) < 20) {
          stable = true;
          break;
        }
        previousHeight = currentHeight;
      }
      if (!stable) warnings.push('Page layout was still changing when the screenshot was captured.');

      window.scrollTo(0, 0);
      await delay(200);
      return {
        width: Math.max(document.body?.scrollWidth || 0, document.documentElement?.scrollWidth || 0, window.innerWidth || 0),
        height: getPageHeight(),
        warnings,
        expanded,
      };
    },
    args: [skipExpansion],
  });

  const result = results[0]?.result;
  if (!result?.width || !result?.height) throw new Error('Could not determine the selected page dimensions.');
  return result;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForWebsite(tabId, jobId, reportProgress) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (cancelledJobs.has(jobId)) {
      const error = new Error('Capture request was cancelled.');
      error.code = 'CANCELLED';
      throw error;
    }
    try {
      const tab = await chrome.tabs.get(tabId);
      const page = await getPageInfo(tabId);
      const auth = getWebsiteAuthenticationStatus(page);
      if (auth === 'LOGIN_REQUIRED') {
        const error = new Error('The website requires login in the central Chrome profile.');
        error.code = 'LOGIN_REQUIRED';
        throw error;
      }
      if (tab.status === 'complete' && documentReadyPage(page)) return page;
    } catch (error) {
      if (error?.code === 'LOGIN_REQUIRED' || error?.code === 'CANCELLED') throw error;
    }
    reportProgress('Waiting for the website to finish loading.');
    await wait(700);
  }
  const error = new Error('Timed out waiting for the website to load.');
  error.code = 'TARGET_MISMATCH';
  throw error;
}

function documentReadyPage(page) {
  return Boolean(page.url) && page.title !== undefined;
}

async function captureCentralWebsiteJob(job, reportProgress) {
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
  const tabs = await chrome.tabs.query({});
  let tab = findBestMatchingTab(tabs, target.href);
  let temporary = false;
  const activeTabsBefore = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const originalActiveTab = activeTabsBefore[0]?.id;
  if (!tab) {
    try {
      tab = await chrome.tabs.create({ url: target.href, active: false });
      temporary = true;
    } catch {
      const error = new Error('Could not open an inactive capture tab in the central Chrome profile.');
      error.code = 'TAB_CREATE_FAILED';
      throw error;
    }
  } else {
    console.info('[website-capture] selected existing tab', {
      jobId: job.jobId,
      tabId: tab.id,
      host: target.hostname,
      captureMode,
    });
  }
  if (temporary) {
    console.info('[website-capture] created temporary inactive tab', {
      jobId: job.jobId,
      tabId: tab.id,
      host: target.hostname,
      captureMode,
    });
  }

  try {
    if (!Number.isInteger(tab.id)) throw new Error('Chrome did not provide a capture tab.');
    if (captureMode === 'REQUESTED_URL' && !temporary && tab.url !== target.href) {
      reportProgress('Navigating the matching Chrome tab to the requested URL.');
      await chrome.tabs.update(tab.id, { url: target.href });
    } else if (captureMode === 'CURRENT_PAGE') {
      reportProgress('Capturing the current page in the matching Chrome tab.');
    }
    reportProgress('Waiting for the website to load.');
    await waitForWebsite(tab.id, job.jobId, reportProgress);
    if (cancelledJobs.has(job.jobId)) throw Object.assign(new Error('Capture request was cancelled.'), { code: 'CANCELLED' });

    const page = await getPageInfo(tab.id);
    const auth = getWebsiteAuthenticationStatus(page);
    if (auth === 'LOGIN_REQUIRED') throw Object.assign(new Error('The website requires login in the central Chrome profile.'), { code: 'LOGIN_REQUIRED' });

    let prepared;
    if (temporary) {
      reportProgress(auth === 'UNKNOWN'
        ? 'Preparing website content. Login status could not be verified.'
        : 'Preparing website content and images for capture.');
      prepared = await preparePage(tab.id);
    } else {
      prepared = {
        width: page.width,
        height: page.height,
        warnings: [],
      };
    }
    if (cancelledJobs.has(job.jobId)) throw Object.assign(new Error('Capture request was cancelled.'), { code: 'CANCELLED' });

    const captureStartTab = await chrome.tabs.get(tab.id);
    let captureStartUrl;
    try {
      captureStartUrl = new URL(captureStartTab.url || page.url).href;
    } catch {
      throw Object.assign(new Error('Chrome could not determine the current capture tab URL.'), { code: 'TARGET_MISMATCH' });
    }
    reportProgress('Capturing the website.');
    const screenshot = await captureWithDevTools(tab.id, prepared.width, prepared.height);
    const finalTab = await chrome.tabs.get(tab.id);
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
    return {
      dataUrl: `data:image/png;base64,${screenshot.data}`,
      width: screenshot.width,
      height: screenshot.height,
      finalUrl: finalUrl.href,
      capturedAt: new Date().toISOString(),
      warnings: [...prepared.warnings, ...(auth === 'UNKNOWN' ? ['Login status could not be verified; the page was captured according to the configured policy.'] : [])],
    };
  } finally {
    if (temporary && Number.isInteger(tab.id)) {
      try {
        await chrome.tabs.remove(tab.id);
      } catch {
        // The temporary tab may already have been closed by the user.
      }
    }
    if (originalActiveTab !== undefined) {
      const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const currentActiveTab = activeTabs[0]?.id;
      if (currentActiveTab !== undefined && currentActiveTab !== originalActiveTab) {
        console.warn('[website-capture] active tab changed during capture; not forcing focus restoration', {
          jobId: job.jobId,
          originalActiveTab,
          currentActiveTab,
        });
      }
    }
  }
}

async function captureWithDevTools(tabId, width, height) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    await chrome.debugger.sendCommand(target, 'Page.enable');
    const metrics = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
    const contentSize = metrics.cssContentSize || metrics.contentSize;
    const captureWidth = Math.ceil(contentSize?.width || width);
    const captureHeight = Math.ceil(contentSize?.height || height);
    if (!captureWidth || !captureHeight) {
      throw new Error('Chrome DevTools could not determine the full-page dimensions.');
    }
    const screenshot = await chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: captureWidth, height: captureHeight, scale: 1 },
    });
    if (!screenshot?.data) throw new Error('Chrome DevTools returned no screenshot data.');
    return { data: screenshot.data, width: captureWidth, height: captureHeight };
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function captureTab(tabId, sourceUrl) {
  const tab = await chrome.tabs.get(tabId);
  if (!Number.isInteger(tab.id) || !/^https?:\/\//i.test(tab.url || '')) {
    throw new Error('The matching Chrome webpage tab is no longer available.');
  }

  const page = await getPageInfo(tabId);
  const auth = getWebsiteAuthenticationStatus(page);
  if (auth === 'LOGIN_REQUIRED') {
    const error = new Error('Login is required on this website in the central Chrome profile.');
    error.code = 'LOGIN_REQUIRED';
    throw error;
  }

  const prepared = await preparePage(tabId);
  const screenshot = await captureWithDevTools(tabId, prepared.width, prepared.height);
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
  const reportProgress = (progress) => sendMessage({ type: 'JOB_PROGRESS', jobId: job.jobId, progress });
  if (cancelledJobs.has(job.jobId)) {
    cancelledJobs.delete(job.jobId);
    sendMessage({ type: 'JOB_RESULT', jobId: job.jobId, error: { code: 'CANCELLED' } });
    return;
  }
  try {
    const result = await captureCentralWebsiteJob(job, reportProgress);
    if (cancelledJobs.has(job.jobId)) {
      sendMessage({ type: 'JOB_RESULT', jobId: job.jobId, error: { code: 'CANCELLED' } });
    } else {
      sendMessage({ type: 'JOB_RESULT', jobId: job.jobId, result });
    }
  } catch (error) {
    sendMessage({
      type: 'JOB_RESULT',
      jobId: job.jobId,
      error: { code: error?.code || 'CAPTURE_FAILED' },
    });
  } finally {
    cancelledJobs.delete(job.jobId);
  }
}

export function handleBridgeMessage(message, sendMessage) {
  if (message.type === 'CANCEL_JOB' && typeof message.jobId === 'string') {
    cancelledJobs.add(message.jobId);
    return;
  }
  if (message.type !== 'CAPTURE_JOB' || typeof message.jobId !== 'string') return;
  enqueueCapture(() => executeCentralCaptureJob(message, sendMessage));
}

export function connectCentralBridge() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local || centralSocket) return;
  chrome.storage.local.get(['bridgeUrl', 'bridgeToken']).then(({ bridgeUrl, bridgeToken }) => {
    if (!bridgeUrl || !bridgeToken || centralSocket) return;
    let parsed;
    try {
      parsed = new URL(bridgeUrl);
    } catch {
      return;
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || !['ws:', 'wss:'].includes(parsed.protocol)) return;

    const socket = new WebSocket(parsed.href);
    centralSocket = socket;
    let heartbeat;
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'AUTH', token: bridgeToken }));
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
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(outgoing));
      });
    });
    socket.addEventListener('close', () => {
      clearInterval(heartbeat);
      if (centralSocket === socket) centralSocket = undefined;
      const reconnectTimer = setTimeout(connectCentralBridge, 3000);
      reconnectTimer.unref?.();
    });
    socket.addEventListener('error', () => socket.close());
  }).catch(() => {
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
