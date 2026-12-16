import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { config } from '../config/env.js';

export interface BrowserSession {
  context: BrowserContext;
  userDataDir: string;
}

export interface CreateBrowserSessionOptions {
  headless?: boolean;
}

export async function createBrowserSession(options: CreateBrowserSessionOptions = {}): Promise<BrowserSession> {
  const baseDir = path.resolve(process.cwd(), '.browser-sessions');
  await fs.mkdir(baseDir, { recursive: true });
  // Persist one shared profile so an authenticated login can be reused by later captures.
  const userDataDir = path.join(baseDir, 'shared-profile');
  await fs.mkdir(userDataDir, { recursive: true });

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: options.headless ?? config.headless,
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    args: ['--disable-dev-shm-usage', '--no-sandbox'],
    ignoreHTTPSErrors: false,
  });

  context.setDefaultNavigationTimeout(config.navigationTimeoutMs);
  context.setDefaultTimeout(config.navigationTimeoutMs);

  return { context, userDataDir };
}

export async function closeBrowserSession(session?: BrowserSession | { context?: BrowserContext; userDataDir?: string }) {
  if (!session) return;
  try {
    await session.context?.close();
  } catch {
    // ignore
  }
}
