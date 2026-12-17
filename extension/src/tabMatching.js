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

function rankMatchingTabs(tabs, targetUrl) {
  return tabs
    .filter((tab) => Number.isInteger(tab.id) && /^https?:\/\//i.test(tab.url || ''))
    .map((tab) => {
      try {
        const url = new URL(tab.url);
        if (url.origin !== targetUrl.origin) return undefined;
        return {
          tab,
          exact: url.href === targetUrl.href,
          samePath: url.pathname === targetUrl.pathname && url.search === targetUrl.search,
        };
      } catch {
        return undefined;
      }
    })
    .filter((candidate) => candidate !== undefined)
    .sort((left, right) => (
      Number(right.tab.lastAccessed || 0) - Number(left.tab.lastAccessed || 0)
      || Number(right.exact) - Number(left.exact)
      || Number(right.samePath) - Number(left.samePath)
      || left.tab.id - right.tab.id
    ))
    .map(({ tab }) => tab);
}

export function findBestMatchingTab(tabs, rawUrl) {
  const targetUrl = parseHttpUrl(rawUrl);
  return rankMatchingTabs(tabs, targetUrl)[0];
}

export function findMatchingTab(tabs, rawUrl) {
  const targetUrl = parseHttpUrl(rawUrl);
  const tab = findBestMatchingTab(tabs, targetUrl.href);
  if (tab) return tab;

  const error = new Error(`This website is not open in a Chrome tab. Open ${targetUrl.origin} in Chrome, then try again.`);
  error.code = 'TAB_NOT_FOUND';
  throw error;
}
