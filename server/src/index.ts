import { createApp } from './app.js';
import { config } from './config/env.js';
import { cleanupExpiredSessions, ensureScreenshotDir } from './services/captureStore.js';

async function main() {
  await ensureScreenshotDir();
  const app = createApp();

  const server = app.listen(config.port, config.host, () => {
    console.log(`Screenshot server listening on http://${config.host}:${config.port}`);
  });

  const timer = setInterval(() => {
    cleanupExpiredSessions().catch(() => {});
  }, config.browserCleanupIntervalMs);
  timer.unref();

  const shutdown = () => {
    clearInterval(timer);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
