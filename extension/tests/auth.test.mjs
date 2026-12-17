import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getWebsiteAuthenticationStatus } from '../src/auth.js';

const extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Chrome extension package', () => {
  it('has a valid MV3 manifest whose referenced scripts exist', async () => {
    const manifest = JSON.parse(await readFile(path.join(extensionRoot, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.background.type, 'module');
    for (const script of [
      manifest.background.service_worker,
      ...manifest.content_scripts.flatMap((item) => item.js),
      'src/auth.js',
      'src/tabMatching.js',
      'src/pagePreparation.js',
      manifest.options_page,
    ]) {
      await assert.doesNotReject(readFile(path.join(extensionRoot, script)));
    }
    for (const permission of ['debugger', 'scripting', 'tabs']) {
      assert.ok(manifest.permissions.includes(permission));
    }
    assert.ok(manifest.permissions.includes('storage'));
  });

  it('returns modular website authentication statuses', () => {
    assert.equal(getWebsiteAuthenticationStatus({
      url: 'https://mail.google.com/mail/u/0/#inbox',
      hasPassword: false,
      hasEmail: false,
      gmailAppVisible: true,
    }), 'AUTHENTICATED');
    assert.equal(getWebsiteAuthenticationStatus({
      url: 'https://mail.google.com/mail/u/0/',
      hasPassword: true,
      hasEmail: true,
      gmailAppVisible: false,
    }), 'LOGIN_REQUIRED');
    assert.equal(getWebsiteAuthenticationStatus({
      url: 'https://accounts.google.com/v3/signin/identifier?service=mail&continue=https%3A%2F%2Fmail.google.com%2F',
      hasPassword: false,
      hasEmail: false,
      gmailAppVisible: false,
    }), 'LOGIN_REQUIRED');
    assert.equal(getWebsiteAuthenticationStatus({
      url: 'https://example.com/',
      hasPassword: false,
      hasEmail: false,
      gmailAppVisible: false,
    }), 'UNKNOWN');
  });
});
