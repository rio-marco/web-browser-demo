import { Router } from 'express';
import { cancelCentralJob, centralStatus, createCentralJob, getCentralJob, getCentralJobImage } from '../controllers/centralCaptureController.js';
import { captureLimiter } from '../middleware/rateLimit.js';
import { requireTrustedCaptureClient } from '../middleware/trustedCaptureClient.js';
import { asyncHandler } from '../utils/errors.js';

export const centralCapturesRouter = Router();

centralCapturesRouter.get('/central/status', requireTrustedCaptureClient, centralStatus);
centralCapturesRouter.post('/jobs', requireTrustedCaptureClient, captureLimiter, asyncHandler(async (req, res) => createCentralJob(req, res)));
centralCapturesRouter.get('/jobs/:jobId', requireTrustedCaptureClient, asyncHandler(async (req, res) => getCentralJob(req, res)));
centralCapturesRouter.get('/jobs/:jobId/image', requireTrustedCaptureClient, asyncHandler(async (req, res) => getCentralJobImage(req, res)));
centralCapturesRouter.delete('/jobs/:jobId', requireTrustedCaptureClient, asyncHandler(async (req, res) => cancelCentralJob(req, res)));
