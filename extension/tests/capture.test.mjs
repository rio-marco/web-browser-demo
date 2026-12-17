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
    gmailMessageVisible: true,
  },
  calls: {
    queriedWindows: [],
    attachedTabs: [],
    screenshotTabs: [],
    detachedTabs: [],
    createdTabs: 0,
    reloadedTabs: [],
    updatedTabs: [],
    failScreenshot: false,
    navigateDuringScreenshotTo: undefined,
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
    update: async (tabId, properties) => {
      state.calls.updatedTabs.push(tabId);
      const tab = state.tabs.find((item) => item.id === tabId);
      Object.assign(tab, properties);
      if (properties.url) state.page.url = properties.url;
      return tab;
    },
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
        if (state.calls.failScreenshot) throw new Error('CDP screenshot failed.');
        if (state.calls.navigateDuringScreenshotTo) {
          state.tabs[0].url = state.calls.navigateDuringScreenshotTo;
          state.page.url = state.calls.navigateDuringScreenshotTo;
        }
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
  storage: {
    local: {
      get: async () => ({}),
    },
    onChanged: {
      addListener() {},
    },
  },
};

let handleMessage;
let executeCentralCaptureJob;
let connectCentralBridge;

before(async () => {
  globalThis.chrome = chromeMock;
  ({ handleMessage, executeCentralCaptureJob, connectCentralBridge } = await import('../src/background.js?capture-test'));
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
    gmailMessageVisible: true,
  };
  state.calls.queriedWindows.length = 0;
  state.calls.attachedTabs.length = 0;
  state.calls.screenshotTabs.length = 0;
  state.calls.detachedTabs.length = 0;
  state.calls.createdTabs = 0;
  state.calls.reloadedTabs.length = 0;
  state.calls.updatedTabs.length = 0;
  state.calls.failScreenshot = false;
  state.calls.navigateDuringScreenshotTo = undefined;
});

describe('existing Chrome tab capture', () => {
  it('responds to the extension readiness ping', async () => {
    assert.deepEqual(await handleMessage({ type: 'PING' }), { ready: true });
  });

  describe('central Gmail capture jobs', () => {
    const messageId = '18c1abcdef123456';
    const messageUrl = `https://mail.google.com/mail/u/0/#inbox/${messageId}`;

    beforeEach(() => {
      state.tabs = [{ id: 17, url: 'https://mail.google.com/mail/u/0/#inbox', title: 'Inbox - Gmail', active: true }];
      state.page.url = 'https://mail.google.com/mail/u/0/#inbox';
    });

    it('navigates an existing Gmail tab, verifies the requested message id, and returns a CDP screenshot', async () => {
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-1', url: messageUrl, messageId },
        (message) => messages.push(message),
      );

      const result = messages.find((message) => message.type === 'JOB_RESULT');
      assert.deepEqual(state.calls.updatedTabs, [17]);
      assert.deepEqual(state.calls.attachedTabs, [17]);
      assert.equal(result.result.finalUrl, messageUrl);
      assert.equal(result.result.dataUrl, 'data:image/png;base64,cG5n');
      assert.ok(messages.some((message) => message.type === 'JOB_PROGRESS'));
      assert.equal(state.calls.createdTabs, 0);
    });

    it('captures an already-open matching message without navigating the tab', async () => {
      state.tabs[0].url = messageUrl;
      state.page.url = messageUrl;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-2', url: messageUrl, messageId },
        (message) => messages.push(message),
      );
      assert.deepEqual(state.calls.updatedTabs, []);
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').result.finalUrl, messageUrl);
    });

    it('rejects a job whose message id does not match its approved URL', async () => {
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-3', url: messageUrl, messageId: '18c1different123' },
        (message) => messages.push(message),
      );
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'TARGET_MISMATCH');
      assert.deepEqual(state.calls.updatedTabs, []);
    });

    it('reports a signed-out central Gmail profile without opening another login tab', async () => {
      const signInUrl = 'https://accounts.google.com/v3/signin/identifier?service=mail&continue=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F';
      state.tabs = [{ id: 22, url: signInUrl, title: 'Sign in', active: true }];
      state.page = { ...state.page, url: signInUrl, title: 'Sign in', hasPassword: true, hasEmail: true, gmailAppVisible: false };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-4', url: messageUrl, messageId },
        (message) => messages.push(message),
      );
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'GMAIL_AUTH_REQUIRED');
      assert.equal(state.calls.createdTabs, 0);
      assert.deepEqual(state.calls.updatedTabs, []);
    });

    it('reports when no existing Gmail tab is available', async () => {
      state.tabs = [{ id: 2, url: 'http://localhost:5173/', title: 'App' }];
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-5', url: messageUrl, messageId },
        (message) => messages.push(message),
      );
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'BROWSER_UNAVAILABLE');
    });

    it('returns a capture error and detaches CDP when screenshot capture fails', async () => {
      state.calls.failScreenshot = true;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-failure', url: messageUrl, messageId },
        (message) => messages.push(message),
      );
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'CAPTURE_FAILED');
      assert.deepEqual(state.calls.detachedTabs, [17]);
    });

    it('discards a screenshot if the Gmail tab changes messages during CDP capture', async () => {
      state.tabs[0].url = messageUrl;
      state.page.url = messageUrl;
      state.calls.navigateDuringScreenshotTo = 'https://mail.google.com/mail/u/0/#inbox/18c1fedcba654321';
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-race', url: messageUrl, messageId },
        (message) => messages.push(message),
      );
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'TARGET_MISMATCH');
    });

    it('connects to the loopback backend, authenticates, and returns a received capture job', async () => {
      const originalWebSocket = globalThis.WebSocket;
      const sockets = [];
      class FakeWebSocket {
        static OPEN = 1;
        constructor(url) {
          this.url = url;
          this.readyState = 0;
          this.listeners = new Map();
          this.sent = [];
          sockets.push(this);
        }
        addEventListener(type, listener) {
          const listeners = this.listeners.get(type) || [];
          listeners.push(listener);
          this.listeners.set(type, listeners);
        }
        send(data) { this.sent.push(JSON.parse(data)); }
        emit(type, event = {}) {
          for (const listener of this.listeners.get(type) || []) listener(event);
        }
        close() {
          this.readyState = 3;
          this.emit('close');
        }
      }

      globalThis.WebSocket = FakeWebSocket;
      chromeMock.storage.local.get = async () => ({
        bridgeUrl: 'ws://127.0.0.1:3002',
        bridgeToken: 'central-bridge-token-that-is-long-enough',
      });
      connectCentralBridge();
      await new Promise((resolve) => setImmediate(resolve));
      const socket = sockets[0];
      assert.equal(socket.url, 'ws://127.0.0.1:3002/');
      socket.readyState = FakeWebSocket.OPEN;
      socket.emit('open');
      assert.deepEqual(socket.sent[0], {
        type: 'AUTH',
        token: 'central-bridge-token-that-is-long-enough',
      });
      socket.emit('message', { data: JSON.stringify({ type: 'BRIDGE_READY' }) });
      assert.ok(socket.sent.some((message) => message.type === 'PING'));

      const messageId = '18c1abcdef123456';
      const jobUrl = `https://mail.google.com/mail/u/0/#inbox/${messageId}`;
      socket.emit('message', { data: JSON.stringify({
        type: 'CAPTURE_JOB',
        jobId: 'ws-central-job',
        url: jobUrl,
        messageId,
      }) });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const response = socket.sent.find((message) => message.type === 'JOB_RESULT');
      assert.equal(response.jobId, 'ws-central-job');
      assert.equal(response.result.finalUrl, jobUrl);

      socket.close();
      globalThis.WebSocket = originalWebSocket;
      chromeMock.storage.local.get = async () => ({});
    });
  });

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
