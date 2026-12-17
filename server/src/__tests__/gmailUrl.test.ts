import { describe, expect, it } from 'vitest';
import { extractGmailMessageId, validateApprovedGmailUrl } from '../utils/gmailUrl.js';

const approvedUrl = 'https://mail.google.com/mail/u/0/#inbox/18c1abcdef123456';

describe('approved Gmail URL validation', () => {
  it('normalizes an exact approved URL and extracts its message identifier', () => {
    const request = validateApprovedGmailUrl(
      'https://MAIL.GOOGLE.COM/mail/u/0/#inbox/18c1abcdef123456',
      [approvedUrl],
    );
    expect(request).toEqual({ url: approvedUrl, messageId: '18c1abcdef123456' });
  });

  it('rejects unapproved message IDs and non-message Gmail pages', () => {
    expect(() => validateApprovedGmailUrl('https://mail.google.com/mail/u/0/#inbox/18c1different123', [approvedUrl]))
      .toThrow(/not approved/);
    expect(() => validateApprovedGmailUrl('https://mail.google.com/mail/u/0/#inbox', [approvedUrl]))
      .toThrow(/specific approved Gmail message/);
  });

  it('rejects arbitrary hosts, subdomains, non-HTTPS URLs, query URLs, and embedded credentials', () => {
    for (const url of [
      'http://mail.google.com/mail/u/0/#inbox/18c1abcdef123456',
      'https://mail.google.com.attacker.test/mail/u/0/#inbox/18c1abcdef123456',
      'https://example.com/mail/u/0/#inbox/18c1abcdef123456',
      'https://mail.google.com/mail/u/0/?q=anything#inbox/18c1abcdef123456',
      'https://user:pass@mail.google.com/mail/u/0/#inbox/18c1abcdef123456',
      'https://mail.google.com/mail/u/0/#search/query',
    ]) {
      expect(() => validateApprovedGmailUrl(url, [approvedUrl])).toThrow();
    }
  });

  it('rejects missing and oversized input', () => {
    expect(() => validateApprovedGmailUrl(undefined, [approvedUrl])).toThrow();
    expect(() => validateApprovedGmailUrl(`${approvedUrl}${'x'.repeat(2048)}`, [approvedUrl])).toThrow();
  });

  it('extracts IDs only from supported Gmail message URLs', () => {
    expect(extractGmailMessageId(approvedUrl)).toBe('18c1abcdef123456');
    expect(extractGmailMessageId('https://example.com/#inbox/18c1abcdef123456')).toBeUndefined();
  });
});
