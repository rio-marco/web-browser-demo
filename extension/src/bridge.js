const APP_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://192.168.0.131:5173',
]);

window.addEventListener('message', (event) => {
  if (
    event.source !== window
    || event.origin !== location.origin
    || !APP_ORIGINS.has(event.origin)
    || event.data?.channel !== 'website-screenshot-request'
    || typeof event.data.requestId !== 'string'
  ) return;

  chrome.runtime.sendMessage({
    channel: 'website-screenshot-app',
    type: event.data.type,
    tabId: event.data.tabId,
    url: event.data.url,
  }).then((response) => {
    window.postMessage({
      channel: 'website-screenshot-response',
      requestId: event.data.requestId,
      ...response,
    }, location.origin);
  }).catch((error) => {
    window.postMessage({
      channel: 'website-screenshot-response',
      requestId: event.data.requestId,
      ok: false,
      error: { code: 'EXTENSION_UNAVAILABLE', message: error.message || 'Chrome extension is unavailable.' },
    }, location.origin);
  });
});
