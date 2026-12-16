import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { findMatchingTab } from '../src/tabMatching.js';

const gmailUrl = 'https://mail.google.com/mail/u/0/#inbox';
const gmailTab = {
  id: 17,
  url: gmailUrl,
  title: 'Inbox - Gmail',
  active: false,
};

const state = {
  tabs: [gmailTab, { id: 2, url: 'http://localhost:5173/', title: 'Screenshot app' }],
  page: {
    url: gmailUrl,
    title: 'Inbox - Gmail',
    hasPassword: false,
    hasEmail: false,
    gmailAppVisible: true,
  },
  calls: {
    queriedWindows: [],
    attachedTabs: [],
    screenshotTabs: [],
    detachedTabs: [],
    createdTabs: 0,
    reloadedTabs: [],
    updatedTabs: [],
  },
};

const chromeMock = {
  tabs: {
    query: async (queryInfo) => {
      state.calls.queriedWindows.push(queryInfo);
      return state.tabs;
    },
    get: async (tabId) => state.tabs.find((tab) => tab.id === tabId),
    create: async () => { state.calls.createdTabs += 1; },
    reload: async (tabId) => { state.calls.reloadedTabs.push(tabId); },
    update: async (tabId) => { state.calls.updatedTabs.push(tabId); },
  },
  scripting: {
    executeScript: async ({ func }) => {
      if (func.name === 'inspectPage') return [{ result: state.page }];
      if (func.toString().includes('maxExpandAttempts')) {
        return [{ result: { width: 1280, height: 2600, warnings: [], expanded: 2 } }];
      }
      throw new Error('Unexpected injected script.');
    },
  },
  debugger: {
    attach: async ({ tabId }) => { state.calls.attachedTabs.push(tabId); },
    sendCommand: async ({ tabId }, method) => {
      if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width: 1280, height: 2600 } };
      if (method === 'Page.captureScreenshot') {
        state.calls.screenshotTabs.push(tabId);
        return { data: 'cG5n' };
      }
      return {};
    },
    detach: async ({ tabId }) => { state.calls.detachedTabs.push(tabId); },
  },
  runtime: {
    onMessage: {
      addListener() {},
    },
  },
};

let handleMessage;

before(async () => {
  globalThis.chrome = chromeMock;
  ({ handleMessage } = await import('../src/background.js?capture-test'));
});

after(() => {
  delete globalThis.chrome;
});

beforeEach(() => {
  state.tabs = [gmailTab, { id: 2, url: 'http://localhost:5173/', title: 'Screenshot app' }];
  state.page = {
    url: gmailUrl,
    title: 'Inbox - Gmail',
    hasPassword: false,
    hasEmail: false,
    gmailAppVisible: true,
  };
  state.calls.queriedWindows.length = 0;
  state.calls.attachedTabs.length = 0;
  state.calls.screenshotTabs.length = 0;
  state.calls.detachedTabs.length = 0;
  state.calls.createdTabs = 0;
  state.calls.reloadedTabs.length = 0;
  state.calls.updatedTabs.length = 0;
});

describe('existing Chrome tab capture', () => {
  it('matches and captures an already-open Gmail tab through CDP without creating a tab', async () => {
    const result = await handleMessage({ type: 'CAPTURE_URL', url: gmailUrl });

    assert.equal(result.tabId, gmailTab.id);
    assert.equal(result.dataUrl, 'data:image/png;base64,cG5n');
    assert.deepEqual(state.calls.queriedWindows, [{ currentWindow: true }]);
    assert.deepEqual(state.calls.attachedTabs, [gmailTab.id]);
    assert.deepEqual(state.calls.screenshotTabs, [gmailTab.id]);
    assert.equal(state.calls.createdTabs, 0);
  });

  it('matches a Gmail sign-in redirect to the requested existing Gmail URL', () => {
    const signInTab = {
      id: 23,
      url: 'https://accounts.google.com/v3/signin/identifier?service=mail&continue=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F',
    };
    assert.equal(findMatchingTab([signInTab], gmailUrl), signInTab);
  });

  it('matches an already-open Gmail page when only its hash differs', () => {
    assert.equal(findMatchingTab([gmailTab], 'https://mail.google.com/mail/u/0/'), gmailTab);
  });

  it('does not open a new tab when the submitted URL is not already open', async () => {
    state.tabs = [{ id: 2, url: 'http://localhost:5173/', title: 'Screenshot app' }];

    await assert.rejects(
      handleMessage({ type: 'CAPTURE_URL', url: gmailUrl }),
      /not open in a tab in the current Chrome window/,
    );
    assert.equal(state.calls.createdTabs, 0);
    assert.deepEqual(state.calls.attachedTabs, []);
  });

  it('refreshes the same tab by capturing its current page without reloading or navigating', async () => {
    const originalUrl = gmailTab.url;

    const result = await handleMessage({ type: 'REFRESH_TAB', tabId: gmailTab.id });

    assert.equal(result.tabId, gmailTab.id);
    assert.deepEqual(state.calls.attachedTabs, [gmailTab.id]);
    assert.deepEqual(state.calls.screenshotTabs, [gmailTab.id]);
    assert.deepEqual(state.calls.reloadedTabs, []);
    assert.deepEqual(state.calls.updatedTabs, []);
    assert.equal(gmailTab.url, originalUrl);
  });

  it('rejects signed-out Gmail in the matched tab without opening a login tab', async () => {
    const signInUrl = 'https://accounts.google.com/v3/signin/identifier?service=mail&continue=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F';
    state.tabs = [{ ...gmailTab, url: signInUrl }];
    state.page = {
      url: signInUrl,
      title: 'Sign in - Google Accounts',
      hasPassword: true,
      hasEmail: true,
      gmailAppVisible: false,
    };

    await assert.rejects(
      handleMessage({ type: 'CAPTURE_URL', url: gmailUrl }),
      /Gmail is signed out in the existing Chrome tab/,
    );
    assert.equal(state.calls.createdTabs, 0);
    assert.deepEqual(state.calls.attachedTabs, []);
  });
});
