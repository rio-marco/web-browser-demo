import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const bool = (v: string | undefined, fallback: boolean) => {
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
};

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: num(process.env.PORT, 3001),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://192.168.0.131:5173',
  appBaseUrl: process.env.APP_BASE_URL || `http://192.168.0.131:${process.env.PORT || 3001}`,
  // Default false for local demo so "Open login browser" can show a real window.
  headless: bool(process.env.HEADLESS, false),
  navigationTimeoutMs: num(process.env.NAVIGATION_TIMEOUT_MS, 45000),
  imageLoadTimeoutMs: num(process.env.IMAGE_LOAD_TIMEOUT_MS, 20000),
  screenshotTimeoutMs: num(process.env.SCREENSHOT_TIMEOUT_MS, 60000),
  maxPageHeightPx: num(process.env.MAX_PAGE_HEIGHT_PX, 40000),
  maxConcurrentSessions: num(process.env.MAX_CONCURRENT_SESSIONS, 3),
  sessionExpirationMs: num(process.env.SESSION_EXPIRATION_MS, 30 * 60 * 1000),
  screenshotDir: process.env.SCREENSHOT_DIR || path.resolve(process.cwd(), '../screenshots'),
  browserCleanupIntervalMs: num(process.env.BROWSER_CLEANUP_INTERVAL_MS, 60000),
  maxScreenshotBytes: num(process.env.MAX_SCREENSHOT_BYTES, 25 * 1024 * 1024),
  maxExpansionAttempts: num(process.env.MAX_EXPANSION_ATTEMPTS, 40),
  scrollStepPx: num(process.env.SCROLL_STEP_PX, 900),
  scrollDelayMs: num(process.env.SCROLL_DELAY_MS, 250),
  // test-only escape hatch for local fixture servers; keep false in normal use
  allowLocalhost: bool(process.env.ALLOW_LOCALHOST, false),
};
