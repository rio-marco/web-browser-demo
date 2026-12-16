import { describe, expect, it } from 'vitest';
import { validateHttpUrl } from './url';

describe('validateHttpUrl', () => {
  it('accepts http/https and preserves full URL', () => {
    const r = validateHttpUrl('https://mail.google.com/mail/u/0/#inbox/FMfcgzQ');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe('https://mail.google.com/mail/u/0/#inbox/FMfcgzQ');
  });

  it('rejects empty/invalid/unsupported', () => {
    expect(validateHttpUrl('')).toMatchObject({ ok: false });
    expect(validateHttpUrl('not a url')).toMatchObject({ ok: false });
    expect(validateHttpUrl('javascript:alert(1)')).toMatchObject({ ok: false });
  });
});
