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

async function preparePage(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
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

      for (const details of Array.from(document.querySelectorAll('details:not([open])')).slice(0, maxExpandAttempts)) {
        const label = labelOf(details.querySelector('summary') || details);
        if (!dangerous.test(label)) {
          details.open = true;
          expanded += 1;
        }
      }

      for (const element of Array.from(document.querySelectorAll(selectors))) {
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
  });

  const result = results[0]?.result;
  if (!result?.width || !result?.height) throw new Error('Could not determine the selected page dimensions.');
  return result;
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
  if (message.type === 'CAPTURE_URL') {
    if (typeof message.url !== 'string') throw new Error('Enter a website URL to capture.');
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const tab = findMatchingTab(tabs, message.url);
    return captureTab(tab.id, new URL(message.url).href);
  }
  if (message.type === 'REFRESH_TAB') {
    if (!Number.isInteger(message.tabId)) throw new Error('The screenshot tab is no longer available.');
    const tab = await chrome.tabs.get(message.tabId);
    return captureTab(tab.id, tab.url);
  }
  throw new Error('Unsupported extension request.');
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
