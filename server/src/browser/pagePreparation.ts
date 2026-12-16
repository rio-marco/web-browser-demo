import type { Page } from 'playwright';
import { config } from '../config/env.js';
import { assertSafePublicHttpUrl, isAllowedNavigationUrl } from '../utils/urlValidation.js';
import type { ProgressEvent } from '../types/capture.js';

type Emit = (event: ProgressEvent) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function safeGoto(page: Page, rawUrl: string, emit: Emit) {
  const url = await assertSafePublicHttpUrl(rawUrl);
  // block dangerous navigations (install once per page)
  const anyPage = page as any;
  if (!anyPage.__routeInstalled) {
    anyPage.__routeInstalled = true;
    await page.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (!isAllowedNavigationUrl(reqUrl)) {
      await route.abort('blockedbyclient');
      return;
    }
    // allow http/https only; also block private network targets by resolving navigation requests
    try {
      const u = new URL(reqUrl);
      if (['http:', 'https:'].includes(u.protocol)) {
        // for top-level navigations we validated; for subresources, best-effort block localhost/private by hostname literal
        const host = u.hostname.toLowerCase();
        if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
          await route.abort('blockedbyclient');
          return;
        }
      }
    } catch {
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });
  }

  emit({ step: 'load', status: 'running', message: 'Navigating to the website...' });
  let response: any = null;
  const gotoOnce = async (waitUntil: 'domcontentloaded' | 'commit' | 'load') => page.goto(url.toString(), { waitUntil, timeout: config.navigationTimeoutMs });
  try {
    response = await gotoOnce('domcontentloaded');
  } catch (err: any) {
    const msg = String(err?.message || '');
    const aborted = msg.includes('ERR_ABORTED') || msg.includes('frame was detached') || msg.includes('interrupted by another navigation');
    if (aborted) {
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    } else {
      // Retry once for transient network/DNS hiccups.
      await sleep(1000);
      try {
        response = await gotoOnce('commit');
      } catch (err2: any) {
        const msg2 = String(err2?.message || err?.message || '');
        if (msg2.includes('ERR_NAME_NOT_RESOLVED')) {
          throw Object.assign(new Error('Could not resolve the website address from the capture browser. Check network/DNS access and try again.'), { statusCode: 502 });
        }
        if (msg2.includes('ERR_CONNECTION_REFUSED') || msg2.includes('ERR_CONNECTION_TIMED_OUT') || msg2.includes('ERR_INTERNET_DISCONNECTED')) {
          throw Object.assign(new Error('The capture browser could not connect to the website. Check network access and try again.'), { statusCode: 502 });
        }
        if (msg2.includes('ERR_BLOCKED_BY_CLIENT')) {
          throw Object.assign(new Error('Navigation was blocked by safety rules.'), { statusCode: 400 });
        }
        throw Object.assign(new Error(`Navigation failed: ${msg2.split('\n')[0].slice(0, 200)}`), { statusCode: 502 });
      }
    }
  }
  if (!response) {
    // can happen for redirects/aborted nav; still inspect the page
  } else if (response.status() >= 400) {
    // don't fail hard for 401/403 as auth may be needed; report as warning context
    emit({ step: 'load', status: 'running', message: `Page responded with HTTP ${response.status()}. Continuing checks...` });
  }

  // wait for DOM usable + settle with fallback
  await page.waitForLoadState('domcontentloaded', { timeout: Math.min(config.navigationTimeoutMs, 15000) }).catch(() => {});
  await Promise.race([
    page.waitForLoadState('load', { timeout: Math.min(config.navigationTimeoutMs, 15000) }).catch(() => {}),
    sleep(Math.min(config.navigationTimeoutMs, 15000)),
  ]);
  // network settle best-effort (sites like Gmail keep connections open)
  await Promise.race([
    page.waitForLoadState('networkidle', { timeout: 5000 }),
    sleep(5000),
  ]).catch(() => {});

  await page.waitForFunction(() => document.readyState === 'interactive' || document.readyState === 'complete', { timeout: 10000 }).catch(() => {});

  let finalUrl = page.url();
  // If navigation aborted before landing, try one softer recovery.
  if (!finalUrl || finalUrl === 'about:blank') {
    try {
      response = await page.goto(url.toString(), { waitUntil: 'load', timeout: config.navigationTimeoutMs });
      finalUrl = page.url();
    } catch {
      finalUrl = page.url();
    }
  }
  if (!finalUrl || finalUrl === 'about:blank') {
    throw Object.assign(new Error('Navigation failed before the page could load.'), { statusCode: 502 });
  }
  await assertSafePublicHttpUrl(finalUrl).catch(() => {
    throw Object.assign(new Error('Navigation ended on a blocked or unsupported URL.'), { statusCode: 400 });
  });
  return { finalUrl, responseStatus: response?.status() };
}

export function detectAuthWall(finalUrl: string, title: string, contentHint: string): boolean {
  const t = title.toLowerCase();
  const c = contentHint.toLowerCase();
  const identityHosts = [
    'accounts.google.com',
    'login.microsoftonline.com',
    'login.live.com',
    'login.yahoo.com',
    'login.apple.com',
  ];
  const authPathSegments = ['login', 'signin', 'sign-in', 'sign_in', 'auth', 'sso', 'session'];
  const textHints = ['sign in', 'log in', 'login', 'authenticate', 'enter your password', 'verify your identity', 'sign in to continue'];

  let urlMatch = false;
  try {
    const parsed = new URL(finalUrl);
    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname.toLowerCase().split('/').filter(Boolean);
    urlMatch = identityHosts.some((h) => host === h || host.endsWith(`.${h}`))
      || host.startsWith('login.')
      || (host === 'workspace.google.com' && segments.includes('intl'))
      || segments.some((segment) => authPathSegments.includes(segment) || segment.includes('servicelogin'));
  } catch {
    const url = finalUrl.toLowerCase();
    urlMatch = identityHosts.some((h) => url.includes(h)) || /\/login|\/signin|\/sign-in|\/auth|\/sso/.test(url);
  }

  const textMatch = textHints.some((h) => t.includes(h) || c.includes(h));
  const credentialHint = c.includes('password') || c.includes('email') || c.includes('username');
  return urlMatch || (textMatch && credentialHint);
}

export async function getPageAuthSignals(page: Page) {
  return page.evaluate(() => {
    const pwd = !!document.querySelector('input[type="password"]');
    const email = !!document.querySelector('input[type="email"], input[name*="user" i], input[name*="email" i]');
    const text = document.body?.innerText?.slice(0, 2000) || '';
    return { hasPassword: pwd, hasEmail: email, text };
  });
}

export async function expandCollapsibleSections(page: Page, emit: Emit) {
  emit({ step: 'expand', status: 'running', message: 'Scanning for collapsible sections...' });
  const result = await page.evaluate(async ({ maxAttempts }) => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const CLICKABLE = 'button, [role="button"], summary, [aria-expanded], a[role="button"]';
    const DANGEROUS = /delete|remove|cancel|close|sign out|log out|logout|submit|send|pay|purchase|buy|checkout|confirm|approve|reject|decline|unsubscribe/i;
    const EXPANDISH = /expand|show more|more|details|open|view more|see more|read more|disclosure|accordion|toggle/i;

    const isVisible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect?.();
      const style = window.getComputedStyle(el as HTMLElement);
      if (!r) return false;
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };

    const safeLabel = (el: Element) => {
      const h = el as HTMLElement;
      return [h.innerText, h.getAttribute('aria-label'), h.getAttribute('title'), h.getAttribute('aria-controls')]
        .filter(Boolean)
        .join(' ')
        .trim();
    };

    const clicked = new Set<Element>();
    let expanded = 0;
    let scanned = 0;

    // native details
    const details = Array.from(document.querySelectorAll('details:not([open])'));
    for (const d of details.slice(0, maxAttempts)) {
      scanned++;
      const summary = d.querySelector('summary');
      const label = safeLabel(summary || d);
      if (DANGEROUS.test(label)) continue;
      try {
        (d as HTMLDetailsElement).open = true;
        expanded++;
      } catch { /* ignore */ }
    }

    const candidates = Array.from(document.querySelectorAll(CLICKABLE));
    for (const el of candidates) {
      if (expanded >= maxAttempts) break;
      if (!(el instanceof HTMLElement)) continue;
      if (clicked.has(el)) continue;
      if (!isVisible(el)) continue;
      if (el.isContentEditable) continue;
      if (el.closest('input, textarea, select, form [type="submit"]')) continue;

      const label = safeLabel(el);
      if (DANGEROUS.test(label)) continue;
      // avoid nav/menu links
      const ariaExpanded = el.getAttribute('aria-expanded');
      const ariaControls = el.getAttribute('aria-controls');
      const isSummary = el.tagName.toLowerCase() === 'summary';
      const classHint = (el.className && String(el.className) || '').toLowerCase();
      const dataHint = JSON.stringify(el.dataset || {}).toLowerCase();
      const likelyExpand = ariaExpanded === 'false' || isSummary || (!!ariaControls && /collapse|accordion|expand|section/i.test(ariaControls)) || EXPANDISH.test(label) || /accordion|collapse|expand|toggle/i.test(classHint) || /accordion|collapse|expand|toggle/i.test(dataHint);

      if (!likelyExpand) continue;
      if (ariaExpanded === 'true') continue;
      // skip obvious navigation links
      if (el.tagName.toLowerCase() === 'a') {
        const href = (el as HTMLAnchorElement).getAttribute('href') || '';
        if (href && !href.startsWith('#') && !href.startsWith('javascript:')) continue;
      }

      scanned++;
      try {
        el.scrollIntoView({ block: 'center' });
        await sleep(80);
        el.click();
        clicked.add(el);
        expanded++;
        await sleep(120);
      } catch {
        // ignore element
      }
    }

    return { expanded, scanned };
  }, { maxAttempts: config.maxExpansionAttempts });

  if (result.scanned === 0) {
    emit({ step: 'expand', status: 'completed', message: 'No collapsible sections detected.' });
    return { expanded: 0, warning: undefined };
  }
  emit({ step: 'expand', status: 'completed', message: `Expanded ${result.expanded} section(s).` });
  return { expanded: result.expanded, warning: undefined };
}

export async function loadAllImages(page: Page, emit: Emit) {
  emit({ step: 'images', status: 'running', message: 'Scrolling page to trigger lazy-loaded content...' });

  const metrics = await page.evaluate(async ({ stepPx, delayMs, timeoutMs, maxHeight }) => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const start = Date.now();
    const viewport = window.innerHeight || 900;
    const getHeight = () => Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0, document.body?.offsetHeight || 0);
    let lastHeight = getHeight();
    let stableRounds = 0;
    let y = 0;

    while (Date.now() - start < timeoutMs) {
      window.scrollTo(0, y);
      await sleep(delayMs);
      const height = Math.min(getHeight(), maxHeight);
      if (y + viewport >= height) {
        // bottom reached; see if content grows
        const newHeight = getHeight();
        if (newHeight <= lastHeight + 10) {
          stableRounds++;
          if (stableRounds >= 2) break;
        } else {
          stableRounds = 0;
          lastHeight = newHeight;
        }
      } else {
        y = Math.min(y + stepPx, height);
      }
      if (getHeight() > maxHeight) break;
    }

    window.scrollTo(0, 0);
    await sleep(300);
    return { scrolledTo: getHeight(), durationMs: Date.now() - start };
  }, { stepPx: config.scrollStepPx, delayMs: config.scrollDelayMs, timeoutMs: config.imageLoadTimeoutMs, maxHeight: config.maxPageHeightPx });

  emit({ step: 'images', status: 'running', message: 'Waiting for images to finish loading...' });

  const imageStats = await page.evaluate(async ({ timeoutMs }) => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const start = Date.now();

    const waitForImage = async (img: HTMLImageElement) => {
      // trigger lazy attrs
      if (img.loading === 'lazy') {
        try { img.loading = 'eager'; } catch { /* ignore */ }
      }
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          setTimeout(done, 1500);
        });
      }
      // decode best effort
      if ('decode' in img && typeof img.decode === 'function') {
        try { await (img as any).decode(); } catch { /* broken image or unsupported */ }
      }
    };

    const imgs = Array.from(document.images || []);
    for (const img of imgs) {
      if (Date.now() - start > timeoutMs) break;
      await waitForImage(img);
    }

    // background images: give them a moment after scroll
    await sleep(300);

    // final pass
    const all = Array.from(document.images || []);
    const broken: string[] = [];
    let pending = 0;
    for (const img of all) {
      const ok = img.complete && img.naturalWidth > 0;
      if (!ok) {
        // some images may be intentionally invisible trackers; count as pending/broken only if has src
        const src = img.currentSrc || img.src || '';
        if (src && !src.startsWith('data:')) {
          if (!img.complete) pending++; else broken.push(src.slice(0, 200));
        }
      }
    }
    return { total: all.length, brokenCount: broken.length, pending, broken: broken.slice(0, 5) };
  }, { timeoutMs: config.imageLoadTimeoutMs });

  // allow layout to settle
  await sleep(500);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(200);

  const warning = imageStats.brokenCount > 0 || imageStats.pending > 0
    ? `Some images may not have fully loaded (${imageStats.pending} pending, ${imageStats.brokenCount} broken).`
    : undefined;

  emit({
    step: 'images',
    status: warning ? 'warning' : 'completed',
    message: warning || `Loaded images (${imageStats.total} detected).`,
  });

  return { ...imageStats, scrolled: metrics.scrolledTo, warning };
}

export async function prepareForScreenshot(page: Page, emit: Emit) {
  emit({ step: 'prepare', status: 'running', message: 'Verifying page readiness for full-page capture...' });
  const info = await page.evaluate(async () => {
    const height = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
    const width = Math.max(document.body?.scrollWidth || 0, document.documentElement?.scrollWidth || 0, window.innerWidth || 0);
    // layout stability check
    const h1 = height;
    await new Promise((r) => setTimeout(r, 500));
    const h2 = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
    return { height: h2, width, stable: Math.abs(h2 - h1) < 20, readyState: document.readyState, title: document.title || '' };
  });

  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await sleep(200);

  if (!info.width || !info.height) {
    throw Object.assign(new Error('Could not determine page dimensions for screenshot.'), { statusCode: 500 });
  }

  const warning = !info.stable ? 'Page layout may still be changing; screenshot was captured after a short stabilization wait.' : undefined;
  emit({ step: 'prepare', status: warning ? 'warning' : 'completed', message: warning || `Page ready (${info.width}×${info.height}px).` });
  return { ...info, warning };
}
