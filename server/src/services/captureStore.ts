import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { config } from '../config/env.js';
import type { CaptureSession, CaptureStatusResponse, ProgressEvent, StepState } from '../types/capture.js';

const sessions = new Map<string, CaptureSession>();

export function defaultSteps(): StepState[] {
  return [
    { id: 'load', label: 'Wait for webpage loading', status: 'pending' },
    { id: 'expand', label: 'Expand all collapsible sections', status: 'pending' },
    { id: 'images', label: 'Load all images', status: 'pending' },
    { id: 'prepare', label: 'Capture full webpage', status: 'pending' },
  ];
}

export function createSession(sourceUrl: string): CaptureSession {
  const id = nanoid(12);
  const now = Date.now();
  const session: CaptureSession = {
    id,
    sourceUrl,
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    authRequired: false,
    loginAvailable: true,
    warnings: [],
    steps: defaultSteps(),
    listeners: new Set(),
    busy: false,
  };
  sessions.set(id, session);
  return session;
}

export function getSession(id: string): CaptureSession | undefined {
  const s = sessions.get(id);
  if (s) s.lastActivityAt = Date.now();
  return s;
}

export function requireSession(id: string): CaptureSession {
  const s = getSession(id);
  if (!s) throw Object.assign(new Error('Capture session not found or expired.'), { statusCode: 404 });
  return s;
}

export function listSessions() {
  return Array.from(sessions.values());
}

export function updateSession(session: CaptureSession, patch: Partial<CaptureSession>) {
  Object.assign(session, patch, { updatedAt: Date.now(), lastActivityAt: Date.now() });
  return session;
}

export function emit(session: CaptureSession, event: ProgressEvent) {
  updateSession(session, {});
  for (const listener of session.listeners) {
    try { listener(event); } catch { /* ignore */ }
  }
}

export function setStep(session: CaptureSession, stepId: StepState['id'], status: StepState['status'], message?: string) {
  session.steps = session.steps.map((s) => s.id === stepId ? { ...s, status, message } : s);
  emit(session, { step: stepId, status, message });
}

export function resetSteps(session: CaptureSession) {
  session.steps = defaultSteps();
  session.warnings = [];
  session.error = undefined;
}

export function toStatusResponse(session: CaptureSession): CaptureStatusResponse {
  const { filePath: _ignored, ...shot } = session.screenshot || ({} as any);
  void _ignored;
  return {
    captureId: session.id,
    status: session.status,
    sourceUrl: session.sourceUrl,
    finalUrl: session.finalUrl,
    authRequired: session.authRequired,
    loginAvailable: session.loginAvailable,
    warnings: session.warnings,
    error: session.error,
    screenshot: session.screenshot ? (shot as any) : undefined,
    steps: session.steps,
  };
}

export async function deleteSession(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  // Close context but keep shared profile dir so login can be reused.
  try { await s.context?.close(); } catch { /* ignore */ }
  if (s.screenshot?.filePath) {
    await fs.rm(s.screenshot.filePath, { force: true }).catch(() => {});
  }
}

export async function cleanupExpiredSessions() {
  const now = Date.now();
  for (const s of listSessions()) {
    if (now - s.lastActivityAt > config.sessionExpirationMs) {
      await deleteSession(s.id);
    }
  }
}

export async function ensureScreenshotDir() {
  await fs.mkdir(path.resolve(config.screenshotDir), { recursive: true });
}

export function sessionCount() {
  return sessions.size;
}
