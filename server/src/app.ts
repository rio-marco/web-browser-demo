import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { config } from './config/env.js';
import { capturesRouter } from './routes/captures.js';
import { centralCapturesRouter } from './routes/centralCaptures.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { errorMiddleware } from './utils/errors.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', false);
  app.use(cors({
    origin: (origin, callback) => callback(null, !origin || config.allowedFrontendOrigins.includes(origin)),
    credentials: false,
  }));
  app.use(express.json({ limit: '10kb' }));
  app.use('/api', apiLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'website-screenshot-demo' });
  });

  app.use('/api/captures', capturesRouter);
  app.use('/api', centralCapturesRouter);

  // serve screenshots statically only via controlled route; no public static dir exposure

  // serve built client in production if present
  const clientDist = path.resolve(process.cwd(), '../client/dist');
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(clientDist, 'index.html'), (err) => {
      if (err) next();
    });
  });

  app.use(errorMiddleware);
  return app;
}
