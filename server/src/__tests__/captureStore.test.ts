import { describe, expect, it } from 'vitest';
import { createSession, toStatusResponse, setStep, resetSteps } from '../services/captureStore.js';

describe('capture store', () => {
  it('creates a session with default steps', () => {
    const s = createSession('https://example.com');
    expect(s.id).toBeTruthy();
    expect(s.sourceUrl).toBe('https://example.com');
    expect(s.steps).toHaveLength(4);
    expect(s.steps.every((st) => st.status === 'pending')).toBe(true);
  });

  it('updates step status and maps to status response', () => {
    const s = createSession('https://example.com');
    setStep(s, 'load', 'running', 'Loading...');
    setStep(s, 'load', 'completed', 'Done');
    const r = toStatusResponse(s);
    expect(r.captureId).toBe(s.id);
    expect(r.steps.find((x) => x.id === 'load')?.status).toBe('completed');
  });

  it('resets steps and warnings', () => {
    const s = createSession('https://example.com');
    setStep(s, 'load', 'completed');
    s.warnings.push('w');
    s.error = 'e';
    resetSteps(s);
    expect(s.steps.every((st) => st.status === 'pending')).toBe(true);
    expect(s.warnings).toEqual([]);
    expect(s.error).toBeUndefined();
  });
});
