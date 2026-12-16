function parseHttpUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter a valid HTTP or HTTPS URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs can be captured.');
  }
  return url;
}

function isGmailSignInForTarget(tabUrl, targetUrl) {
  if (targetUrl.hostname !== 'mail.google.com') return false;
  let candidate;
  try {
    candidate = new URL(tabUrl);
  } catch {
    return false;
  }
  if (candidate.hostname !== 'accounts.google.com') return false;
  return candidate.searchParams.get('service') === 'mail'
    || (candidate.searchParams.get('continue') || '').includes('mail.google.com');
}

function preferActiveTab(tabs) {
  return tabs.find((tab) => tab.active) || tabs[0];
}

export function findMatchingTab(tabs, rawUrl) {
  const targetUrl = parseHttpUrl(rawUrl);
  const targetWithoutHash = new URL(targetUrl);
  targetWithoutHash.hash = '';
  const candidates = tabs.filter((tab) => Number.isInteger(tab.id) && /^https?:\/\//i.test(tab.url || ''));

  const exact = candidates.filter((tab) => {
    try {
      return new URL(tab.url).href === targetUrl.href;
    } catch {
      return false;
    }
  });
  if (exact.length) return preferActiveTab(exact);

  const samePage = candidates.filter((tab) => {
    try {
      const candidate = new URL(tab.url);
      candidate.hash = '';
      return candidate.href === targetWithoutHash.href;
    } catch {
      return false;
    }
  });
  if (samePage.length) return preferActiveTab(samePage);

  const gmailSignInTabs = candidates.filter((tab) => isGmailSignInForTarget(tab.url, targetUrl));
  if (gmailSignInTabs.length) return preferActiveTab(gmailSignInTabs);

  const error = new Error(`This URL is not open in a tab in the current Chrome window. Open ${targetUrl.href} in Chrome, then try again.`);
  error.code = 'TAB_NOT_FOUND';
  throw error;
}
