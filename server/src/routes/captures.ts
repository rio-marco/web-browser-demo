import { Router } from 'express';
import { asyncHandler } from '../utils/errors.js';
import { captureLimiter } from '../middleware/rateLimit.js';
import { requireLoopbackClient } from '../middleware/loopbackOnly.js';
import { getCaptureStatus, loginCapture, prepareCapture, refreshScreenshot, removeCapture, resumeCapture, serveScreenshot, streamCaptureEvents, takeScreenshot } from '../controllers/captureController.js';

export const capturesRouter = Router();

capturesRouter.use(requireLoopbackClient);
capturesRouter.post('/prepare', captureLimiter, asyncHandler(prepareCapture));
capturesRouter.get('/:captureId/events', asyncHandler(streamCaptureEvents));
capturesRouter.get('/:captureId/status', asyncHandler(getCaptureStatus));
capturesRouter.post('/:captureId/resume', captureLimiter, asyncHandler(resumeCapture));
capturesRouter.post('/:captureId/screenshot', captureLimiter, asyncHandler(takeScreenshot));
capturesRouter.post('/:captureId/refresh', captureLimiter, asyncHandler(refreshScreenshot));
capturesRouter.get('/:captureId/image', asyncHandler(serveScreenshot));
capturesRouter.post('/:captureId/login', captureLimiter, asyncHandler(loginCapture));
capturesRouter.delete('/:captureId', asyncHandler(removeCapture));
