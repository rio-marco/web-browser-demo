const form = document.getElementById('settings-form');
const urlInput = document.getElementById('bridge-url');
const tokenInput = document.getElementById('bridge-token');
const status = document.getElementById('status');

chrome.storage.local.get(['bridgeUrl', 'bridgeToken']).then(({ bridgeUrl, bridgeToken }) => {
  if (bridgeUrl) urlInput.value = bridgeUrl;
  if (bridgeToken) tokenInput.value = bridgeToken;
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  let url;
  try {
    url = new URL(urlInput.value);
  } catch {
    status.textContent = 'Enter a valid local bridge URL.';
    return;
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !['ws:', 'wss:'].includes(url.protocol)) {
    status.textContent = 'The bridge must use localhost or loopback; network hosts are not allowed.';
    return;
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    status.textContent = 'The bridge URL cannot include a path, query, or fragment.';
    return;
  }
  if (tokenInput.value.length < 32) {
    status.textContent = 'The bridge token must contain at least 32 characters.';
    return;
  }
  await chrome.storage.local.set({ bridgeUrl: url.href, bridgeToken: tokenInput.value });
  status.textContent = 'Saved. The extension is connecting to the central server.';
});
