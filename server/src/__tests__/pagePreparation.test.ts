import { describe, expect, it } from 'vitest';
import { detectAuthWall } from '../browser/pagePreparation.js';
import { getLoginState } from '../services/captureService.js';

function fakePage(url: string, title: string, signals: { hasPassword: boolean; hasEmail: boolean; text: string }) {
  return {
    url: () => url,
    title: async () => title,
    evaluate: async () => signals,
  } as any;
}

describe('authentication wall detection', () => {
  it('does not flag Gmail URLs with continue query parameters', () => {
    expect(detectAuthWall('https://mail.google.com/mail/u/0/?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F', 'Inbox', 'Inbox messaging google mail')).toBe(false);
  });

  it('does not flag ordinary pages that mention sign-in text without credentials', () => {
    expect(detectAuthWall('https://example.com/blog/sign-in-guide', 'Sign in guide', 'Learn how sign in works')).toBe(false);
  });

  it('flags identity provider sign-in pages', () => {
    expect(detectAuthWall('https://accounts.google.com/v3/signin/identifier?service=mail&continue=https%3A%2F%2Fmail.google.com%2F', 'Sign in - Google Accounts', 'email password')).toBe(true);
  });

  it('flags login forms on ordinary pages', () => {
    expect(detectAuthWall('https://example.com/login', 'Example', 'Sign in to continue password')).toBe(true);
  });
});

describe('dedicated browser login state', () => {
  it('treats a Gmail inbox page as authenticated', async () => {
    const state = await getLoginState(fakePage('https://mail.google.com/mail/u/0/#inbox/FMfcgzQjgzlRBxhFQMvBmbrRRQPcLfss', 'Inbox', {
      hasPassword: false,
      hasEmail: false,
      text: 'Inbox Search mail Compose',
    }));
    expect(state.authenticated).toBe(true);
  });

  it('treats a Google sign-in page as unauthenticated', async () => {
    const state = await getLoginState(fakePage('https://accounts.google.com/v3/signin/identifier?service=mail', 'Sign in - Google Accounts', {
      hasPassword: true,
      hasEmail: true,
      text: 'Sign in to continue to Gmail',
    }));
    expect(state.authenticated).toBe(false);
  });

  it('treats a blank page as unauthenticated', async () => {
    const state = await getLoginState(fakePage('about:blank', '', { hasPassword: false, hasEmail: false, text: '' }));
    expect(state.authenticated).toBe(false);
  });
});
