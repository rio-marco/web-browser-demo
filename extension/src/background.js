import { getGmailAuthenticationStatus } from './auth.js';
import { findMatchingTab } from './tabMatching.js';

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
    hasPassword: Boolean(document.querySelector('input[type="password"]')),
    hasEmail: Boolean(document.querySelector('input[type="email"], input[name*="email" i]')),
    gmailAppVisible: Boolean(document.querySelector('[gh="tl"], [role="main"]')),
    gmailMessageVisible: Boolean(document.querySelector('.adn, [data-legacy-message-id], [data-message-id]')),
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

function parseApprovedGmailUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('The central server sent an invalid Gmail URL.');
  }
  const match = /^#(?:inbox|all|sent|starred|important|drafts|spam|trash)\/([A-Za-z0-9_-]{8,})$/.exec(url.hash);
  if (
    url.protocol !== 'https:'
    || url.hostname !== 'mail.google.com'
    || url.port
    || url.username
    || url.password
    || url.search
    || !/^\/mail\/u\/\d+\/?$/.test(url.pathname)
    || !match
  ) {
    throw new Error('The central server sent a URL outside the approved Gmail message format.');
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return { url: url.href, accountPath: url.pathname, messageId: match[1] };
}

function isMailSignInUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.hostname === 'accounts.google.com'
      && (url.searchParams.get('service') === 'mail' || (url.searchParams.get('continue') || '').includes('mail.google.com'));
  } catch {
    return false;
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findCentralGmailTab(target) {
  const tabs = await chrome.tabs.query({});
  const gmailTabs = tabs.filter((tab) => {
    try {
      const url = new URL(tab.url || '');
      return url.hostname === 'mail.google.com' && url.pathname === target.accountPath;
    } catch {
      return false;
    }
  });
  const exactTab = gmailTabs.find((tab) => {
    try {
      return new URL(tab.url).href === target.url;
    } catch {
      return false;
    }
  });
  if (exactTab) return exactTab;
  if (gmailTabs.length) return gmailTabs.find((tab) => tab.active) || gmailTabs[0];

  const signInTab = tabs.find((tab) => isMailSignInUrl(tab.url || ''));
  if (signInTab) return signInTab;
  const anyGmailTab = tabs.find((tab) => {
    try {
      return new URL(tab.url || '').hostname === 'mail.google.com';
    } catch {
      return false;
    }
  });
  return anyGmailTab;
}

async function waitForApprovedMessage(tabId, target, jobId, reportProgress) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (cancelledJobs.has(jobId)) {
      const error = new Error('Capture request was cancelled.');
      error.code = 'CANCELLED';
      throw error;
    }
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
      if (isMailSignInUrl(tab.url || '')) {
        const error = new Error('Gmail is signed out in the central Chrome profile.');
        error.code = 'GMAIL_AUTH_REQUIRED';
        throw error;
      }
      const page = await getPageInfo(tabId);
      const auth = getGmailAuthenticationStatus(page);
      if (auth === 'not-authenticated') {
        const error = new Error('Gmail is signed out in the central Chrome profile.');
        error.code = 'GMAIL_AUTH_REQUIRED';
        throw error;
      }
      if (auth === 'authenticated') {
        const pageUrl = new URL(page.url);
        const match = /^#(?:inbox|all|sent|starred|important|drafts|spam|trash)\/([A-Za-z0-9_-]{8,})$/.exec(pageUrl.hash);
        if (match?.[1] === target.messageId && page.gmailMessageVisible) return page;
      }
    } catch (error) {
      if (error?.code === 'GMAIL_AUTH_REQUIRED' || error?.code === 'CANCELLED') throw error;
    }
    reportProgress('Waiting for Gmail to display the approved message.');
    await wait(700);
  }
  const error = new Error('Timed out waiting for Gmail to display the approved message.');
  error.code = 'TARGET_MISMATCH';
  throw error;
}

async function captureCentralGmailJob(job, reportProgress) {
  const target = parseApprovedGmailUrl(job.url);
  if (job.messageId !== target.messageId) {
    const error = new Error('The approved message identifier did not match the URL.');
    error.code = 'TARGET_MISMATCH';
    throw error;
  }

  let tab = await findCentralGmailTab(target);
  if (!tab || !Number.isInteger(tab.id)) {
    const error = new Error('No existing Gmail tab is open in the central Chrome profile. Open Gmail and sign in there; no login browser will be opened.');
    error.code = 'BROWSER_UNAVAILABLE';
    throw error;
  }

  let pageInfo;
  try {
    pageInfo = await getPageInfo(tab.id);
  } catch {
    pageInfo = undefined;
  }
  const authStatus = pageInfo ? getGmailAuthenticationStatus(pageInfo) : null;
  if (authStatus === 'not-authenticated' || isMailSignInUrl(tab.url || '')) {
    const error = new Error('Gmail is signed out in the central Chrome profile.');
    error.code = 'GMAIL_AUTH_REQUIRED';
    throw error;
  }
  if (cancelledJobs.has(job.jobId)) {
    const error = new Error('Capture request was cancelled.');
    error.code = 'CANCELLED';
    throw error;
  }

  if (new URL(tab.url || '').href !== target.url) {
    reportProgress('Navigating an existing Gmail tab to the approved message.');
    tab = await chrome.tabs.update(tab.id, { url: target.url });
  }

  reportProgress('Waiting for the approved Gmail message to load.');
  const verifiedPage = await waitForApprovedMessage(tab.id, target, job.jobId, reportProgress);
  if (!verifiedPage.gmailAppVisible || !verifiedPage.gmailMessageVisible) {
    const error = new Error('Gmail did not display its authenticated message view.');
    error.code = 'TARGET_MISMATCH';
    throw error;
  }
  if (cancelledJobs.has(job.jobId)) {
    const error = new Error('Capture request was cancelled.');
    error.code = 'CANCELLED';
    throw error;
  }

  reportProgress('Preparing Gmail content and images for capture.');
  const prepared = await preparePage(tab.id, { skipExpansion: true });
  const currentTab = await chrome.tabs.get(tab.id);
  const currentUrl = new URL(currentTab.url || '');
  const currentId = /^#(?:inbox|all|sent|starred|important|drafts|spam|trash)\/([A-Za-z0-9_-]{8,})$/.exec(currentUrl.hash)?.[1];
  const currentPage = await getPageInfo(tab.id);
  if (
    currentUrl.hostname !== 'mail.google.com'
    || currentId !== target.messageId
    || !currentPage.gmailAppVisible
    || !currentPage.gmailMessageVisible
  ) {
    const error = new Error('Gmail navigated away from the approved message.');
    error.code = 'TARGET_MISMATCH';
    throw error;
  }
  if (cancelledJobs.has(job.jobId)) {
    const error = new Error('Capture request was cancelled.');
    error.code = 'CANCELLED';
    throw error;
  }

  reportProgress('Capturing the approved Gmail message.');
  const screenshot = await captureWithDevTools(tab.id, prepared.width, prepared.height);
  const finalTab = await chrome.tabs.get(tab.id);
  const finalUrl = new URL(finalTab.url || '');
  const finalPage = await getPageInfo(tab.id);
  const finalMessageId = /^#(?:inbox|all|sent|starred|important|drafts|spam|trash)\/([A-Za-z0-9_-]{8,})$/.exec(finalUrl.hash)?.[1];
  if (
    finalUrl.hostname !== 'mail.google.com'
    || finalMessageId !== target.messageId
    || !finalPage.gmailAppVisible
    || !finalPage.gmailMessageVisible
  ) {
    const error = new Error('Gmail changed away from the approved message during capture.');
    error.code = 'TARGET_MISMATCH';
    throw error;
  }
  return {
    dataUrl: `data:image/png;base64,${screenshot.data}`,
    width: screenshot.width,
    height: screenshot.height,
    finalUrl: finalUrl.href,
    capturedAt: new Date().toISOString(),
    warnings: prepared.warnings,
  };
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
  const auth = getGmailAuthenticationStatus(page);
  if (auth !== null && auth !== 'authenticated') {
    const error = new Error(auth === 'not-authenticated'
      ? 'Gmail is signed out in the existing Chrome tab. Sign in using that tab, then capture again.'
      : 'Gmail authentication could not be confirmed in the existing Chrome tab. Wait for Gmail to finish loading and try again.');
    error.code = 'GMAIL_AUTH_REQUIRED';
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
    warnings: prepared.warnings,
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
    const result = await captureCentralGmailJob(job, reportProgress);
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
