import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import {
  cancelCentralCaptureJob,
  createCentralCaptureJob,
  getCentralCaptureImage,
  getCentralCaptureJob,
  getCentralCaptureStatus,
} from '../services/centralCaptureQueue.js';
import { validateApprovedGmailUrl } from '../utils/gmailUrl.js';

const requestSchema = z.object({
  url: z.string().min(1).max(2048),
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

export function createCentralJob(req: Request, res: Response) {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A single approved Gmail message URL is required.' });
    return;
  }
  if (!config.approvedGmailUrls.length) {
    res.status(503).json({ error: 'No approved Gmail message URLs are configured on the central server.' });
    return;
  }
  const approved = validateApprovedGmailUrl(parsed.data.url);
  const job = createCentralCaptureJob(approved.url, approved.messageId);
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
