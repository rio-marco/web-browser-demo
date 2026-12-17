import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { findBestMatchingTab, findMatchingTab } from '../src/tabMatching.js';

const gmailUrl = 'https://mail.google.com/mail/u/0/#inbox';
const gmailTab = {
  id: 17,
  url: gmailUrl,
  title: 'Inbox - Gmail',
  active: false,
  status: 'complete',
  lastAccessed: 200,
};

const state = {
  tabs: [gmailTab, { id: 2, url: 'http://localhost:5173/', title: 'Screenshot app' }],
  page: {
    url: gmailUrl,
    title: 'Inbox - Gmail',
    width: 1280,
    height: 900,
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
    createdProperties: [],
    removedTabs: [],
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
      if (queryInfo.active && queryInfo.lastFocusedWindow) return state.tabs.filter((tab) => tab.active);
      return state.tabs;
    },
    get: async (tabId) => state.tabs.find((tab) => tab.id === tabId),
    create: async (properties) => {
      state.calls.createdTabs += 1;
      state.calls.createdProperties.push(properties);
      const tab = { id: 27, url: properties.url, title: 'Captured website', active: false, status: 'complete' };
      state.tabs.push(tab);
      state.page.url = properties.url;
      return tab;
    },
    remove: async (tabId) => {
      state.calls.removedTabs.push(tabId);
      state.tabs = state.tabs.filter((tab) => tab.id !== tabId);
    },
    reload: async (tabId) => { state.calls.reloadedTabs.push(tabId); },
    update: async (tabId, properties) => {
      state.calls.updatedTabs.push(tabId);
      const tab = state.tabs.find((item) => item.id === tabId);
      Object.assign(tab, properties);
      tab.status = 'complete';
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
          const tab = state.tabs.find((item) => item.id === tabId);
          tab.url = state.calls.navigateDuringScreenshotTo;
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
  gmailTab.url = gmailUrl;
  gmailTab.status = 'complete';
  state.page = {
    url: gmailUrl,
    title: 'Inbox - Gmail',
    width: 1280,
    height: 900,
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
  state.calls.createdProperties.length = 0;
  state.calls.removedTabs.length = 0;
  state.calls.reloadedTabs.length = 0;
  state.calls.updatedTabs.length = 0;
  state.calls.failScreenshot = false;
  state.calls.navigateDuringScreenshotTo = undefined;
});

function expectCaptureSucceeded(messages) {
  const result = messages.find((message) => message.type === 'JOB_RESULT');
  assert.ok(result?.result);
}

describe('existing Chrome tab capture', () => {
  it('responds to the extension readiness ping', async () => {
    assert.deepEqual(await handleMessage({ type: 'PING' }), { ready: true });
  });

  describe('central universal capture jobs', () => {
    const targetUrl = 'https://www.example.com/path?q=1#section';

    it('reuses an existing matching Gmail tab without creating, activating, or closing a tab', async () => {
      state.tabs = [gmailTab, { id: 2, url: 'http://localhost:5173/', title: 'Screenshot app', active: true }];
      state.page = {
        url: gmailUrl,
        title: 'Inbox - Gmail',
        width: 1280,
        height: 900,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: true,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'reuse-gmail', url: gmailUrl },
        (message) => messages.push(message),
      );

      expectCaptureSucceeded(messages);
      assert.equal(state.calls.createdTabs, 0);
      assert.deepEqual(state.calls.updatedTabs, []);
      assert.deepEqual(state.calls.removedTabs, []);
      assert.deepEqual(state.calls.attachedTabs, [gmailTab.id]);
      assert.equal(state.tabs.find((tab) => tab.id === 2).active, true);
    });

    it('reuses an existing matching Upwork tab', async () => {
      const upworkUrl = 'https://www.upwork.com/';
      const upworkTab = { id: 31, url: upworkUrl, title: 'Upwork', active: false, status: 'complete', lastAccessed: 400 };
      state.tabs = [upworkTab, { id: 2, url: 'http://localhost:5173/', active: true }];
      state.page = {
        url: upworkUrl,
        title: 'Upwork',
        width: 1440,
        height: 1100,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: false,
        authenticatedIndicatorVisible: true,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'reuse-upwork', url: upworkUrl },
        (message) => messages.push(message),
      );

      expectCaptureSucceeded(messages);
      assert.equal(state.calls.createdTabs, 0);
      assert.deepEqual(state.calls.removedTabs, []);
      assert.deepEqual(state.calls.attachedTabs, [upworkTab.id]);
    });

    it('preserves a Gmail message fragment and navigates an existing tab only when requested URL differs', async () => {
      const messageUrl = `${gmailUrl}/FMfcgzQjgzlRBxhFQMvBmbrRRQPcLfss`;
      state.tabs = [gmailTab, { id: 2, url: 'http://localhost:5173/', active: true }];
      state.page = {
        url: gmailUrl,
        title: 'Inbox - Gmail',
        width: 1280,
        height: 900,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: true,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'navigate-gmail-route', url: messageUrl },
        (message) => messages.push(message),
      );

      expectCaptureSucceeded(messages);
      assert.deepEqual(state.calls.updatedTabs, [gmailTab.id]);
      assert.equal(state.tabs[0].url, messageUrl);
      assert.deepEqual(state.calls.removedTabs, []);
    });

    it('creates an inactive temporary tab only when no matching tab exists and then closes only that tab', async () => {
      state.tabs = [{ id: 2, url: 'http://localhost:5173/', title: 'Screenshot app', active: true }];
      state.page = {
        url: targetUrl,
        title: 'Example',
        width: 1280,
        height: 900,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: false,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'temporary-tab', url: targetUrl },
        (message) => messages.push(message),
      );

      expectCaptureSucceeded(messages);
      assert.deepEqual(state.calls.createdProperties, [{ url: targetUrl, active: false }]);
      assert.deepEqual(state.calls.removedTabs, [27]);
      assert.equal(state.tabs.some((tab) => tab.id === 2), true);
      assert.equal(state.tabs.find((tab) => tab.id === 2).active, true);
    });

    it('captures the current Gmail SPA route on manual Refresh without navigating the tab', async () => {
      const messageUrl = `${gmailUrl}/FMfcgzQjgzlRBxhFQMvBmbrRRQPcLfss`;
      state.tabs = [{ ...gmailTab, url: messageUrl }, { id: 2, url: 'http://localhost:5173/', active: true }];
      state.page = {
        url: messageUrl,
        title: 'Email - Gmail',
        width: 1280,
        height: 1400,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: true,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'refresh-gmail', url: gmailUrl, captureMode: 'CURRENT_PAGE' },
        (message) => messages.push(message),
      );

      expectCaptureSucceeded(messages);
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').result.finalUrl, messageUrl);
      assert.deepEqual(state.calls.updatedTabs, []);
      assert.deepEqual(state.calls.removedTabs, []);
    });

    it('uses the stored URL in an inactive temporary tab when Refresh finds no matching live tab', async () => {
      state.tabs = [{ id: 2, url: 'http://localhost:5173/', active: true }];
      state.page = {
        url: gmailUrl,
        title: 'Inbox - Gmail',
        width: 1280,
        height: 900,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: true,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'refresh-fallback', url: gmailUrl, captureMode: 'CURRENT_PAGE' },
        (message) => messages.push(message),
      );

      expectCaptureSucceeded(messages);
      assert.deepEqual(state.calls.createdProperties, [{ url: gmailUrl, active: false }]);
      assert.deepEqual(state.calls.removedTabs, [27]);
    });

    it('rejects a page whose Gmail SPA route changes during screenshot capture', async () => {
      const messageUrl = `${gmailUrl}/FMfcgzQjgzlRBxhFQMvBmbrRRQPcLfss`;
      state.tabs = [{ ...gmailTab, url: messageUrl }];
      state.page = {
        url: messageUrl,
        title: 'Email - Gmail',
        width: 1280,
        height: 1400,
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: true,
        authenticatedIndicatorVisible: false,
      };
      state.calls.navigateDuringScreenshotTo = `${gmailUrl}/FMfcgzQfCDVMLVgFjdhqDPMDVGGsPRJD`;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'route-race', url: gmailUrl, captureMode: 'CURRENT_PAGE' },
        (message) => messages.push(message),
      );

      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'TARGET_MISMATCH');
      assert.deepEqual(state.calls.removedTabs, []);
    });

    it('creates an inactive dedicated tab and captures the website', async () => {
      state.page = {
        url: targetUrl,
        title: 'Example',
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: false,
        gmailMessageVisible: false,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-job-1', url: targetUrl },
        (message) => messages.push(message),
      );

      const result = messages.find((message) => message.type === 'JOB_RESULT');
      assert.equal(state.calls.createdTabs, 1);
      assert.deepEqual(state.calls.createdProperties, [{ url: targetUrl, active: false }]);
      assert.deepEqual(state.calls.attachedTabs, [27]);
      assert.equal(result.result.finalUrl, targetUrl);
      assert.equal(result.result.dataUrl, 'data:image/png;base64,cG5n');
      assert.ok(messages.some((message) => message.type === 'JOB_PROGRESS'));
      assert.equal(state.tabs.some((tab) => tab.id === 27), false);
      assert.deepEqual(state.calls.removedTabs, [27]);
    });

    it('returns LOGIN_REQUIRED and does not capture login pages', async () => {
      const signInUrl = 'https://www.example.com/login';
      state.page = {
        url: signInUrl,
        title: 'Sign in',
        hasPassword: true,
        hasEmail: true,
        gmailAppVisible: false,
        gmailMessageVisible: false,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-login-job', url: signInUrl },
        (message) => messages.push(message),
      );
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'LOGIN_REQUIRED');
      assert.deepEqual(state.calls.attachedTabs, []);
    });

    it('returns UNKNOWN capture warnings for public pages', async () => {
      state.page = {
        url: targetUrl,
        title: 'Example',
        hasPassword: false,
        hasEmail: false,
        gmailAppVisible: false,
        gmailMessageVisible: false,
        authenticatedIndicatorVisible: false,
      };
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'central-unknown-job', url: targetUrl },
        (message) => messages.push(message),
      );
      const result = messages.find((message) => message.type === 'JOB_RESULT');
      assert.equal(result.result.warnings.some((warning) => /Login status/i.test(warning)), true);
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

  it('matches an already-open Gmail page when only its hash differs', () => {
    const messageTab = { ...gmailTab, url: `${gmailUrl}/FMfcgzQjgzlRBxhFQMvBmbrRRQPcLfss` };
    assert.equal(findBestMatchingTab([messageTab], gmailUrl), messageTab);
    assert.equal(findMatchingTab([messageTab], gmailUrl), messageTab);
  });

  it('selects the most recently active matching tab deterministically and never selects another domain', () => {
    const older = { id: 8, url: gmailUrl, lastAccessed: 100 };
    const recent = { id: 9, url: 'https://mail.google.com/mail/u/0/#inbox/message', lastAccessed: 900 };
    const unrelated = { id: 10, url: 'https://www.upwork.com/', lastAccessed: 1200 };
    assert.equal(findBestMatchingTab([older, recent, unrelated], gmailUrl), recent);
    assert.equal(findBestMatchingTab([unrelated], gmailUrl), undefined);
    assert.throws(() => findMatchingTab([unrelated], gmailUrl), /website is not open/);
  });

  it('does not open a new tab when the submitted URL is not already open', async () => {
    state.tabs = [{ id: 2, url: 'http://localhost:5173/', title: 'Screenshot app' }];

    await assert.rejects(
      handleMessage({ type: 'CAPTURE_URL', url: gmailUrl }),
      /website is not open in a Chrome tab/,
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

});
