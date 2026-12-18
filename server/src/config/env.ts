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
const list = (v: string | undefined) => (v || '').split(',').map((item) => item.trim()).filter(Boolean);
const configuredFrontendOrigins = list(process.env.ALLOWED_FRONTEND_ORIGINS);
const defaultFrontendOrigins = [
  process.env.CLIENT_ORIGIN,
  'http://192.168.0.131:5173',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
].filter((origin): origin is string => Boolean(origin));

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: num(process.env.PORT, 3001),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://192.168.0.131:5173',
  allowedFrontendOrigins: configuredFrontendOrigins.length ? configuredFrontendOrigins : [...new Set(defaultFrontendOrigins)],
  allowedCaptureClientCidrs: list(process.env.CAPTURE_ALLOWED_CLIENT_CIDRS || '127.0.0.1/32,::1/128,192.168.0.0/24'),
  appBaseUrl: process.env.APP_BASE_URL || `http://192.168.0.131:${process.env.PORT || 3001}`,
  extensionBridgeHost: process.env.EXTENSION_BRIDGE_HOST || '127.0.0.1',
  extensionBridgePort: num(process.env.EXTENSION_BRIDGE_PORT, 3002),
  extensionBridgeToken: process.env.EXTENSION_BRIDGE_TOKEN || '',
  captureJobTimeoutMs: num(process.env.CAPTURE_JOB_TIMEOUT_MS, 120000),
  captureQueueWaitTimeoutMs: num(process.env.CAPTURE_QUEUE_WAIT_TIMEOUT_MS, num(process.env.CAPTURE_JOB_TIMEOUT_MS, 120000),),
  captureExecutionTimeoutMs: num(process.env.CAPTURE_EXECUTION_TIMEOUT_MS, num(process.env.CAPTURE_JOB_TIMEOUT_MS, 120000),),
  captureQueueMaxSize: num(process.env.CAPTURE_QUEUE_MAX_SIZE, 25),
  captureJobRetentionMs: num(process.env.CAPTURE_JOB_RETENTION_MS, 5 * 60 * 1000),
  captureMaxRetainedJobs: num(process.env.CAPTURE_MAX_RETAINED_JOBS, 100),
  captureMaxMemoryBytes: num(process.env.CAPTURE_MAX_MEMORY_BYTES, 100 * 1024 * 1024),
  maxScreenshotBytes: num(process.env.MAX_SCREENSHOT_BYTES, 25 * 1024 * 1024),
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
  maxExpansionAttempts: num(process.env.MAX_EXPANSION_ATTEMPTS, 40),
  scrollStepPx: num(process.env.SCROLL_STEP_PX, 900),
  scrollDelayMs: num(process.env.SCROLL_DELAY_MS, 250),
  // test-only escape hatch for local fixture servers; keep false in normal use
  allowLocalhost: bool(process.env.ALLOW_LOCALHOST, false),
};
