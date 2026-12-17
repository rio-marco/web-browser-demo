import { createApp } from './app.js';
import { config } from './config/env.js';
import { cleanupExpiredSessions, ensureScreenshotDir } from './services/captureStore.js';
import { startExtensionBridge } from './services/extensionBridge.js';

async function main() {
  await ensureScreenshotDir();
  const extensionBridge = await startExtensionBridge();
  const app = createApp();

  const server = app.listen(config.port, config.host, () => {
    console.log(`Screenshot server listening on http://${config.host}:${config.port}`);
    console.log(`Private Chrome extension bridge listening on ${config.extensionBridgeHost}:${config.extensionBridgePort}`);
  });

  const timer = setInterval(() => {
    cleanupExpiredSessions().catch(() => {});
  }, config.browserCleanupIntervalMs);
  timer.unref();

  const shutdown = () => {
    clearInterval(timer);
    extensionBridge.close().finally(() => server.close(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
