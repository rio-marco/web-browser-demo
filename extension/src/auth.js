export function getGmailAuthenticationStatus(page) {
  let url;
  try {
    url = new URL(page.url);
  } catch {
    return null;
  }

  const gmailTab = url.hostname === 'mail.google.com';
  const gmailSignInPage = url.hostname === 'accounts.google.com'
    && (url.searchParams.get('service') === 'mail' || (url.searchParams.get('continue') || '').includes('mail.google.com'));
  if (!gmailTab && !gmailSignInPage) return null;
  if (gmailSignInPage) return 'not-authenticated';
  if (page.hasPassword || page.hasEmail) return 'not-authenticated';
  if (page.gmailAppVisible) return 'authenticated';
  return 'unknown';
}
