const loginUrlPatterns = [
  /(^|[/.])(login|signin|sign-in|session|auth|authentication)([/?#.]|$)/i,
];

export function getWebsiteAuthenticationStatus(page) {
  let url;
  try {
    url = new URL(page.url);
  } catch {
    return 'UNKNOWN';
  }

  if (url.hostname === 'accounts.google.com') return 'LOGIN_REQUIRED';
  if (loginUrlPatterns.some((pattern) => pattern.test(`${url.pathname}${url.search}${url.hash}`))) {
    return 'LOGIN_REQUIRED';
  }
  if (page.hasPassword) return 'LOGIN_REQUIRED';

  if (url.hostname === 'mail.google.com' && page.gmailAppVisible) return 'AUTHENTICATED';
  if (page.authenticatedIndicatorVisible) return 'AUTHENTICATED';
  return 'UNKNOWN';
}
