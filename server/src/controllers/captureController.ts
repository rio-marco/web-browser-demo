import type { Request, Response } from 'express';
import { z } from 'zod';
import { assertSafePublicHttpUrl } from '../utils/urlValidation.js';
import { createSession, getSession, requireSession, toStatusResponse, deleteSession, updateSession } from '../services/captureStore.js';
import { assertCanCreateSession, captureScreenshot, getCaptureImagePath, inspectSessionLogin, openLoginBrowser, refreshCapture, runPreparation } from '../services/captureService.js';

const urlSchema = z.object({ url: z.string().min(1) });

export async function prepareCapture(req: Request, res: Response) {
  const parsed = urlSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A website URL is required.' });
    return;
  }
  const url = (await assertSafePublicHttpUrl(parsed.data.url)).toString();
  assertCanCreateSession();
  const session = createSession(url);
  // start async preparation; return id immediately
  void runPreparation(session, url).catch(() => {
    // error already stored/emitted
  });
  res.status(202).json({ success: true, captureId: session.id, status: session.status });
}

export async function resumeCapture(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  const parsed = urlSchema.safeParse(req.body ?? {});
  const url = parsed.success ? (await assertSafePublicHttpUrl(parsed.data.url)).toString() : session.sourceUrl;
  if (session.busy) {
    res.status(409).json({ error: 'A capture operation is already in progress for this session.' });
    return;
  }

  const loginState = await inspectSessionLogin(session);
  if (!loginState.authenticated) {
    updateSession(session, {
      authRequired: true,
      status: 'auth_required',
      finalUrl: loginState.finalUrl,
      loginAvailable: true,
    });
    res.status(401).json({
      error: 'The dedicated browser is still not signed in. Complete sign-in there, then click “I’ve signed in”.',
      loginUrl: loginState.finalUrl,
    });
    return;
  }

  session.authRequired = false;
  void runPreparation(session, url).catch(() => {});
  res.status(202).json({ success: true, captureId: session.id, status: 'preparing' });
}

export async function getCaptureStatus(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  res.json(toStatusResponse(session));
}

export async function streamCaptureEvents(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (data: any) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // initial snapshot
  send({ message: 'Connected to capture progress.', status: session.status });
  for (const step of session.steps) {
    send({ step: step.id, status: step.status, message: step.message });
  }
  if (session.authRequired) send({ authRequired: true, finalUrl: session.finalUrl });
  if (session.status === 'ready') send({ captureReady: true, finalUrl: session.finalUrl });
  if (session.error) send({ error: session.error });

  const listener = (event: any) => send(event);
  session.listeners.add(listener);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    session.listeners.delete(listener);
  });
}

export async function takeScreenshot(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  const meta = await captureScreenshot(session);
  const { filePath: _ignored, ...pub } = meta;
  void _ignored;
  res.json(pub);
}

export async function refreshScreenshot(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  const meta = await refreshCapture(session);
  const { filePath: _ignored, ...pub } = meta;
  void _ignored;
  res.json(pub);
}

export async function serveScreenshot(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  const filePath = await getCaptureImagePath(session);
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(filePath);
}

export async function loginCapture(req: Request, res: Response) {
  const session = requireSession(req.params.captureId);
  const result = await openLoginBrowser(session);
  res.json({ ok: true, ...result });
}

export async function removeCapture(req: Request, res: Response) {
  const session = getSession(req.params.captureId);
  if (session) await deleteSession(session.id);
  res.status(204).end();
}
