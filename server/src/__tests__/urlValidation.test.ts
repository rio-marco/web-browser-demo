import { describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async (hostname: string) => {
      if (hostname === 'example.com') return [{ address: '93.184.216.34', family: 4 }];
      if (hostname === 'private.example') return [{ address: '192.168.0.131', family: 4 }];
      if (hostname === 'mixed.example') return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }];
      return [{ address: '93.184.216.34', family: 4 }];
    }),
  },
}));

import { assertSafePublicHttpUrl } from '../utils/urlValidation.js';

describe('URL validation / SSRF protection', () => {
  it('accepts valid https URLs and preserves query/hash', async () => {
    delete process.env.ALLOW_LOCALHOST;
    const url = await assertSafePublicHttpUrl('https://example.com/path?q=1#frag');
    expect(url.toString()).toBe('https://example.com/path?q=1#frag');
  });

  it('rejects unsupported protocols', async () => {
    delete process.env.ALLOW_LOCALHOST;
    await expect(assertSafePublicHttpUrl('javascript:alert(1)')).rejects.toThrow(/Only HTTP and HTTPS/);
    await expect(assertSafePublicHttpUrl('file:///etc/passwd')).rejects.toThrow(/Only HTTP and HTTPS/);
    await expect(assertSafePublicHttpUrl('data:text/html,hi')).rejects.toThrow(/Only HTTP and HTTPS/);
  });

  it('rejects localhost and private literals', async () => {
    delete process.env.ALLOW_LOCALHOST;
    await expect(assertSafePublicHttpUrl('http://192.168.0.131:3000')).rejects.toThrow(/not allowed/);
    await expect(assertSafePublicHttpUrl('http://192.168.0.131')).rejects.toThrow(/private or local/);
    await expect(assertSafePublicHttpUrl('http://192.168.1.10')).rejects.toThrow(/private or local/);
    await expect(assertSafePublicHttpUrl('http://[::1]/')).rejects.toThrow(/private or local/);
  });

  it('rejects hostnames resolving to private IPs', async () => {
    delete process.env.ALLOW_LOCALHOST;
    await expect(assertSafePublicHttpUrl('https://private.example')).rejects.toThrow(/blocked network/);
    await expect(assertSafePublicHttpUrl('https://mixed.example')).rejects.toThrow(/blocked network/);
  });

  it('rejects embedded credentials', async () => {
    delete process.env.ALLOW_LOCALHOST;
    await expect(assertSafePublicHttpUrl('https://user:pass@example.com')).rejects.toThrow(/credentials/);
  });
});
