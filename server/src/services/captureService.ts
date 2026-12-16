import fs from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { config } from '../config/env.js';
import { createBrowserSession, type CreateBrowserSessionOptions } from '../browser/browserManager.js';
import { detectAuthWall, expandCollapsibleSections, getPageAuthSignals, loadAllImages, prepareForScreenshot, safeGoto } from '../browser/pagePreparation.js';
import type { CaptureSession, ProgressEvent, ScreenshotMeta } from '../types/capture.js';
import { assertSafePublicHttpUrl } from '../utils/urlValidation.js';
import { emit, ensureScreenshotDir, resetSteps, sessionCount, setStep, updateSession } from './captureStore.js';

function emitEvent(session: CaptureSession, event: ProgressEvent) {
  if (event.step && event.status) {
    session.steps = session.steps.map((s) =>
      s.id === event.step ? { ...s, status: event.status!, message: event.message ?? s.message } : s,
    );
  } else if (event.step && event.message) {
    session.steps = session.steps.map((s) => (s.id === event.step ? { ...s, message: event.message } : s));
  }
  emit(session, event);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface LoginState {
  authenticated: boolean;
  finalUrl: string;
}

function isRelatedUrl(url: string, sourceUrl: string) {
  try {
    const current = new URL(url);
    const source = new URL(sourceUrl);
    if (current.hostname === source.hostname) return true;
    if (current.hostname.endsWith(`.${source.hostname}`) || source.hostname.endsWith(`.${current.hostname}`)) return true;
    return current.hostname.endsWith('.google.com') && source.hostname.endsWith('.google.com');
  } catch {
    return false;
  }
}

export async function getLoginState(page: Page): Promise<LoginState> {
  const finalUrl = page.url();
  if (!finalUrl || finalUrl === 'about:blank') return { authenticated: false, finalUrl: finalUrl || 'about:blank' };

  const title = await page.title().catch(() => '');
  const signals = await getPageAuthSignals(page).catch(() => ({ hasPassword: false, hasEmail: false, text: '' }));
  const contentHint = `${signals.text} ${signals.hasPassword ? 'password' : ''} ${signals.hasEmail ? 'email' : ''}`;
  return { authenticated: !detectAuthWall(finalUrl, title, contentHint), finalUrl };
}

export async function inspectSessionLogin(session: CaptureSession): Promise<LoginState> {
  const candidates = (session.context?.pages() || []).filter((page) => !page.isClosed() && isRelatedUrl(page.url(), session.sourceUrl));
  const ordered = session.page && candidates.includes(session.page)
    ? [session.page, ...candidates.filter((page) => page !== session.page)]
    : candidates;

  for (const page of ordered) {
    const state = await getLoginState(page);
    if (state.authenticated) {
      session.page = page;
      return state;
    }
  }

  if (session.page && !session.page.isClosed()) return getLoginState(session.page);
  return { authenticated: false, finalUrl: session.finalUrl || 'about:blank' };
}

async function ensurePage(session: CaptureSession, options: CreateBrowserSessionOptions = {}) {
  if (session.context && session.page && !session.page.isClosed()) return session.page;
  if (session.context) {
    const existing = session.context.pages()[0];
    if (existing) { session.page = existing; return existing; }
    session.page = await session.context.newPage();
    return session.page;
  }
  if (sessionCount() > config.maxConcurrentSessions) {
    // count includes this session; be conservative
  }
  const { context, userDataDir } = await createBrowserSession(options);
  session.context = context;
  session.userDataDir = userDataDir;
  session.page = context.pages()[0] || await context.newPage();
  return session.page;
}

export function assertCanCreateSession() {
  // Only count active sessions; simple limit.
  // sessionCount is checked by caller including soon-to-be-created session.
  if (sessionCount() >= config.maxConcurrentSessions) {
    throw Object.assign(new Error('Too many active capture sessions. Please try again shortly.'), { statusCode: 429 });
  }
}

export async function runPreparation(session: CaptureSession, url: string): Promise<void> {
  if (session.busy) throw Object.assign(new Error('A capture operation is already in progress for this session.'), { statusCode: 409 });
  await assertSafePublicHttpUrl(url); // validate early
  session.busy = true;
  updateSession(session, { status: 'preparing', sourceUrl: url, error: undefined, authRequired: false });
  resetSteps(session);
  emitEvent(session, { message: 'Starting website preparation...' });

  try {
    const page = await ensurePage(session);

    // Step 1: load
    setStep(session, 'load', 'running', 'Opening the website...');
    const nav = await safeGoto(page, url, (e) => emitEvent(session, e));
    session.finalUrl = nav.finalUrl;
    const title = await page.title().catch(() => '');
    const signals = await getPageAuthSignals(page).catch(() => ({ hasPassword: false, hasEmail: false, text: '' }));
    const isAuth = detectAuthWall(nav.finalUrl, title, `${signals.text} ${signals.hasPassword ? 'password' : ''} ${signals.hasEmail ? 'email' : ''}`);

    if (isAuth) {
      session.authRequired = true;
      session.loginAvailable = true;
      updateSession(session, { status: 'auth_required', finalUrl: nav.finalUrl });
      setStep(session, 'load', 'warning', 'Authentication appears to be required.');
      emitEvent(session, { authRequired: true, finalUrl: nav.finalUrl, message: 'Authentication required. Sign in using the dedicated browser session.' });
      return;
    }

    setStep(session, 'load', 'completed', `Page loaded (${new URL(nav.finalUrl).host}).`);

    // Step 2: expand
    setStep(session, 'expand', 'running', 'Looking for collapsible sections...');
    try {
      const expanded = await Promise.race([
        expandCollapsibleSections(page, (e) => emitEvent(session, e)),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('expand-timeout')), 15000)),
      ]);
      if ((expanded as any).warning) session.warnings.push((expanded as any).warning);
    } catch {
      setStep(session, 'expand', 'warning', 'Some sections could not be expanded. Continuing.');
      session.warnings.push('Some collapsible sections could not be expanded safely.');
    }

    // Step 3: images
    setStep(session, 'images', 'running', 'Loading images and lazy content...');
    try {
      const img = await loadAllImages(page, (e) => emitEvent(session, e));
      if (img.warning) session.warnings.push(img.warning);
    } catch {
      setStep(session, 'images', 'warning', 'Image loading did not fully complete. Continuing.');
      session.warnings.push('Image loading timed out or was incomplete.');
    }

    // Step 4: prepare
    setStep(session, 'prepare', 'running', 'Checking full-page capture readiness...');
    const prep = await prepareForScreenshot(page, (e) => emitEvent(session, e));
    if (prep.warning) session.warnings.push(prep.warning);
    if (prep.height > config.maxPageHeightPx) {
      session.warnings.push(`Page is very long (${prep.height}px). Capture height may be limited by browser/system constraints.`);
    }

    updateSession(session, { status: 'ready', finalUrl: page.url(), error: undefined });
    emitEvent(session, { captureReady: true, finalUrl: page.url(), message: 'Preparation complete. Ready to capture.' });
  } catch (err: any) {
    const message = err?.message || 'Website preparation failed.';
    updateSession(session, { status: 'failed', error: message });
    // mark current running step as failed
    const running = session.steps.find((s) => s.status === 'running');
    if (running) setStep(session, running.id, 'failed', message);
    emitEvent(session, { error: message });
    throw err;
  } finally {
    session.busy = false;
  }
}

export async function captureScreenshot(session: CaptureSession): Promise<ScreenshotMeta> {
  if (session.busy) throw Object.assign(new Error('A capture operation is already in progress for this session.'), { statusCode: 409 });
  if (!session.page || session.page.isClosed()) throw Object.assign(new Error('No prepared browser page is available. Please prepare the website again.'), { statusCode: 409 });
  if (session.status !== 'ready' && session.status !== 'completed' && session.status !== 'refreshing') {
    // allow capture when ready; completed allows recapture without refresh
  }
  // ensure still ready-ish
  if (!['ready', 'completed'].includes(session.status)) {
    throw Object.assign(new Error('The page is not ready for capture yet.'), { statusCode: 409 });
  }

  session.busy = true;
  updateSession(session, { status: 'capturing', error: undefined });
  emitEvent(session, { message: 'Capturing full-page screenshot...' });

  try {
    await ensureScreenshotDir();
    const page = session.page;
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await sleep(150);

    // Validate final URL still safe
    const currentUrl = page.url();
    await assertSafePublicHttpUrl(currentUrl);

    const dims = await page.evaluate(() => ({
      width: Math.max(document.body?.scrollWidth || 0, document.documentElement?.scrollWidth || 0, window.innerWidth || 0),
      height: Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0, window.innerHeight || 0),
    }));

    if (dims.height > config.maxPageHeightPx) {
      session.warnings.push(`Page height (${dims.height}px) exceeds configured limit (${config.maxPageHeightPx}px); capture may be clipped by browser limits.`);
    }

    const fileName = `${session.id}-${Date.now()}.png`;
    const filePath = path.resolve(config.screenshotDir, fileName);

    // full page screenshot
    await page.screenshot({
      path: filePath,
      fullPage: true,
      type: 'png',
      timeout: config.screenshotTimeoutMs,
      animations: 'allow',
    });

    const stat = await fs.stat(filePath);
    if (stat.size > config.maxScreenshotBytes) {
      await fs.rm(filePath, { force: true }).catch(() => {});
      throw Object.assign(new Error('The generated screenshot is too large to serve safely.'), { statusCode: 500 });
    }

    // remove previous screenshot file
    if (session.screenshot?.filePath && session.screenshot.filePath !== filePath) {
      await fs.rm(session.screenshot.filePath, { force: true }).catch(() => {});
    }

    const meta: ScreenshotMeta = {
      captureId: session.id,
      screenshotUrl: `/api/captures/${session.id}/image?v=${Date.now()}`,
      width: dims.width,
      height: dims.height,
      capturedAt: new Date().toISOString(),
      finalUrl: currentUrl,
      sourceUrl: session.sourceUrl,
      warnings: [...new Set(session.warnings)],
      filePath,
    };

    updateSession(session, { status: 'completed', screenshot: meta, finalUrl: currentUrl, error: undefined });
    setStep(session, 'prepare', session.steps.find(s => s.id === 'prepare')?.status === 'warning' ? 'warning' : 'completed', 'Full-page screenshot captured.');
    emitEvent(session, { message: 'Screenshot captured.', captureReady: true, finalUrl: currentUrl, done: true });
    return meta;
  } catch (err: any) {
    const message = err?.message || 'Full-page screenshot failed.';
    // keep ready status if page still exists so user can retry
    updateSession(session, { status: session.page && !session.page.isClosed() ? 'ready' : 'failed', error: message });
    emitEvent(session, { error: message });
    throw Object.assign(new Error(message), { statusCode: err?.statusCode || 500 });
  } finally {
    session.busy = false;
  }
}

export async function refreshCapture(session: CaptureSession): Promise<ScreenshotMeta> {
  if (session.busy) throw Object.assign(new Error('A capture operation is already in progress for this session.'), { statusCode: 409 });
  if (!session.sourceUrl) throw Object.assign(new Error('No source URL is available for refresh.'), { statusCode: 400 });
  if (!session.context || !session.page || session.page.isClosed()) {
    throw Object.assign(new Error('The browser session has expired. Please start a new capture.'), { statusCode: 409 });
  }

  const previousScreenshot = session.screenshot;
  updateSession(session, { status: 'refreshing', error: undefined, authRequired: false });
  resetSteps(session);
  emitEvent(session, { message: 'Refreshing the original page...' });
  try {
    // Re-run the same preparation workflow (navigates to the source URL and waits for readiness).
    await runPreparation(session, session.sourceUrl);
    if (session.status === 'auth_required') {
      throw Object.assign(new Error('Authentication is required again. Please sign in and retry refresh.'), { statusCode: 401 });
    }
    if (session.status !== 'ready') {
      throw Object.assign(new Error(session.error || 'Refresh preparation did not complete.'), { statusCode: 500 });
    }
    const meta = await captureScreenshot(session);
    return meta;
  } catch (err: any) {
    // preserve previous screenshot on failure
    if (previousScreenshot) {
      updateSession(session, { status: 'completed', error: err?.message || 'Refresh failed.', screenshot: previousScreenshot });
    } else {
      updateSession(session, { status: 'failed', error: err?.message || 'Refresh failed.' });
    }
    emitEvent(session, { error: session.error });
    throw err;
  } finally {
    session.busy = false;
  }
}

export async function openLoginBrowser(session: CaptureSession): Promise<{ loginUrl: string; message: string; authenticated: boolean; resumed: boolean }> {
  await assertSafePublicHttpUrl(session.sourceUrl);
  if (config.headless && session.context) {
    try {
      await session.context.close();
    } catch { /* ignore */ }
    session.context = undefined;
    session.page = undefined;
  }

  const page = await ensurePage(session, { headless: false });
  try {
    await safeGoto(page, session.sourceUrl, () => {});
  } catch {
    if (!page.url() || page.url() === 'about:blank') {
      throw Object.assign(new Error('Could not open the login page in the dedicated browser session.'), { statusCode: 502 });
    }
  }

  const state = await getLoginState(page);
  if (state.authenticated) {
    const message = 'The dedicated browser is already signed in. Continuing automatically...';
    updateSession(session, { authRequired: false, status: 'preparing', finalUrl: state.finalUrl, error: undefined, loginAvailable: true });
    emitEvent(session, { message, finalUrl: state.finalUrl });
    void runPreparation(session, session.sourceUrl).catch(() => {});
    return { loginUrl: state.finalUrl, message, authenticated: true, resumed: true };
  }

  const loginUrl = state.finalUrl;
  const message = 'The dedicated browser is not signed in. Sign in in the Chromium window, then click “I’ve signed in”. The login is saved for future captures.';
  updateSession(session, { authRequired: true, status: 'auth_required', finalUrl: loginUrl, loginAvailable: true });
  emitEvent(session, { authRequired: true, loginUrl, finalUrl: loginUrl, message });
  return { loginUrl, message, authenticated: false, resumed: false };
}

export async function getCaptureImagePath(session: CaptureSession): Promise<string> {
  if (!session.screenshot?.filePath) {
    throw Object.assign(new Error('No screenshot is available for this capture.'), { statusCode: 404 });
  }
  await fs.access(session.screenshot.filePath);
  return session.screenshot.filePath;
}

export function getPublicScreenshotMeta(session: CaptureSession) {
  if (!session.screenshot) return undefined;
  const { filePath: _ignored, ...rest } = session.screenshot;
  void _ignored;
  return rest;
}
