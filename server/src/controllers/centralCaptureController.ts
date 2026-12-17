import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  cancelCentralCaptureJob,
  createCentralCaptureJob,
  getCentralCaptureImage,
  getCentralCaptureJob,
  getCentralCaptureStatus,
} from '../services/centralCaptureQueue.js';
import { assertSafePublicHttpUrl } from '../utils/urlValidation.js';

const requestSchema = z.object({
  url: z.string().min(1).max(2048),
  captureMode: z.enum(['REQUESTED_URL', 'CURRENT_PAGE']).optional(),
}).strict();

function getOwnerToken(req: Request): string | undefined {
  const authorization = req.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(authorization);
  return match?.[1];
}

export function centralStatus(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getCentralCaptureStatus());
}

export async function createCentralJob(req: Request, res: Response) {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A valid HTTP or HTTPS website URL is required.' });
    return;
  }
  let targetUrl: URL;
  try {
    targetUrl = await assertSafePublicHttpUrl(parsed.data.url);
  } catch (error) {
    const statusCode = error instanceof Object && 'statusCode' in error
      ? Number((error as { statusCode?: number }).statusCode) || 400
      : 400;
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Enter a valid public website URL.',
    });
    return;
  }
  const job = createCentralCaptureJob(targetUrl.href, parsed.data.captureMode || 'REQUESTED_URL');
  res.setHeader('Cache-Control', 'no-store');
  res.status(202).json(job);
}

export function getCentralJob(req: Request, res: Response) {
  const job = getCentralCaptureJob(req.params.jobId, getOwnerToken(req));
  res.setHeader('Cache-Control', 'no-store');
  res.json(job);
}

export function getCentralJobImage(req: Request, res: Response) {
  const image = getCentralCaptureImage(req.params.jobId, getOwnerToken(req));
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Length', image.length);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(image);
}

export function cancelCentralJob(req: Request, res: Response) {
  const job = cancelCentralCaptureJob(req.params.jobId, getOwnerToken(req));
  res.setHeader('Cache-Control', 'no-store');
  res.json(job);
}
