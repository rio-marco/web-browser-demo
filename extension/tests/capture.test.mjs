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
  layoutMetrics: {
    cssContentSize: { width: 1280, height: 2600 },
    cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
    deviceScaleFactor: 1,
  },
  windowState: {
    url: gmailUrl,
    scrollX: 0,
    scrollY: 120,
    viewportWidth: 1280,
    viewportHeight: 900,
    pageWidth: 1280,
    pageHeight: 2600,
    devicePixelRatio: 1,
  },
  calls: {
    queriedWindows: [],
    attachedTabs: [],
    screenshotTabs: [],
    screenshotArgs: [],
    scrollCalls: [],
    restoreCalls: [],
    detachedTabs: [],
    createdTabs: 0,
    createdProperties: [],
    removedTabs: [],
    reloadedTabs: [],
    updatedTabs: [],
    preparedTabs: [],
    activatedTabs: [],
    callSequence: [],
    routeChangedDuringPreparation: false,
    failScreenshot: false,
    failScreenshotOnTile: 0,
    failDebuggerAttach: false,
    failTabQuery: false,
    failTabCreate: false,
    hangPreparation: false,
    hangScreenshot: false,
    hangScreenshotOnTile: 0,
    navigateDuringScreenshotTo: undefined,
    changeHeightDuringScreenshotOnTile: 0,
    changeWidthDuringScreenshotOnTile: 0,
    changeViewportDuringScreenshotOnTile: 0,
    changeViewportDuringScreenshotOnTiles: [],
    changeDeviceScaleFactorDuringScreenshotOnTile: 0,
    scrollMismatchOnTile: 0,
    bitmapSizeMismatchOnTile: 0,
    failCreateImageBitmap: false,
    failConvertToBlob: false,
    screenshotCommandMeta: [],
    layoutMetricsSnapshots: [],
    stitchedDraws: [],
    hangScreenshotResolvers: [],
    rejectScreenshotOnTile: 0,
    rejectScreenshotError: undefined,
  },
};

class MockImageBitmap {
  constructor(width, height) { this.width = width; this.height = height; this.closed = false; }
  close() { this.closed = true; }
}

class MockCanvasContext {
  constructor(canvas) { this.canvas = canvas; this.draws = []; this.fillStyle = ''; this.fillRects = []; }
  fillRect(x, y, width, height) { this.fillRects.push({ x, y, width, height, fillStyle: this.fillStyle }); }
  drawImage(bitmap, ...args) {
    if (args.length === 8) {
      const [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      this.draws.push({ sx, sy, sw, sh, x: dx, y: dy, width: dw, height: dh, bitmapWidth: bitmap.width, bitmapHeight: bitmap.height });
    } else {
      const [x, y, width, height] = args;
      this.draws.push({ x, y, width, height, bitmapWidth: bitmap.width, bitmapHeight: bitmap.height });
    }
  }
}

class MockOffscreenCanvas {
  constructor(width, height) { this.width = width; this.height = height; this.ctx = new MockCanvasContext(this); }
  getContext(type) { return type === '2d' ? this.ctx : null; }
  async convertToBlob() {
    if (state.calls.failConvertToBlob) throw new Error('convertToBlob failed');
    state.calls.stitchedDraws.push(structuredClone(this.ctx.draws));
    // Encode draw metadata for assertions while still producing a PNG-like blob.
    const payload = JSON.stringify({ width: this.width, height: this.height, draws: this.ctx.draws });
    return new Blob([`PNG:${payload}`], { type: 'image/png' });
  }
}

globalThis.OffscreenCanvas = MockOffscreenCanvas;
globalThis.createImageBitmap = async (blob) => {
  if (state.calls.failCreateImageBitmap) throw new Error('bitmap decode failed');
  // Tile blobs are created from base64 PNG bytes in implementation; tests encode size via special markers.
  const text = await blob.text().catch(() => '');
  const marker = text.match(/^TILE:(\d+)x(\d+)$/);
  if (marker) return new MockImageBitmap(Number(marker[1]), Number(marker[2]));
  // Default to 1x1; real sizing is asserted via tile args/plan in tests.
  return new MockImageBitmap(1, 1);
};

const chromeMock = {
  tabs: {
    query: async (queryInfo) => {
      state.calls.queriedWindows.push(queryInfo);
      if (state.calls.failTabQuery) throw new Error('Tabs query failed.');
      if (queryInfo.active && queryInfo.lastFocusedWindow) return state.tabs.filter((tab) => tab.active);
      return state.tabs;
    },
    get: async (tabId) => state.tabs.find((tab) => tab.id === tabId),
    create: async (properties) => {
      if (state.calls.failTabCreate) throw new Error('Tab creation failed.');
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
      if (properties.active) state.calls.activatedTabs.push(tabId);
      const tab = state.tabs.find((item) => item.id === tabId);
      Object.assign(tab, properties);
      tab.status = 'complete';
      if (properties.url) state.page.url = properties.url;
      return tab;
    },
  },
  scripting: {
    executeScript: async ({ func, target, args = [] }) => {
      if (func.name === 'inspectPage') return [{ result: state.page }];
      if (func.name === 'preparePageInDocument') {
        state.calls.preparedTabs.push(target.tabId);
        state.calls.callSequence.push('prepare');
        if (state.calls.hangPreparation) return new Promise(() => {});
        return [{
          result: {
            width: state.windowState.pageWidth,
            height: state.windowState.pageHeight,
            warnings: [],
            stats: {
              detected: 3,
              expanded: 2,
              skippedUnsafe: 1,
              skippedUnsupported: 0,
              scrollSteps: 3,
              images: 4,
              imagesLoaded: 4,
              imagesFailed: 0,
              imagesPending: 0,
              imageDecodeFailures: 0,
              stabilized: true,
              timedOut: false,
              routeChanged: state.calls.routeChangedDuringPreparation,
              durationMs: 42,
            },
          },
        }];
      }
      const src = String(func);
      if (src.includes('scrollX') && src.includes('pageHeight') && !src.includes('scrollTo')) {
        return [{ result: structuredClone(state.windowState) }];
      }
      if (src.includes('scrollTo') && src.includes('requestedY')) {
        const requestedY = args[0];
        state.calls.scrollCalls.push(requestedY);
        const maxY = Math.max(0, (state.windowState.pageHeight || 0) - (state.windowState.viewportHeight || 0));
        state.windowState.scrollY = Math.min(requestedY, maxY);
        state.windowState.scrollX = 0;
        const tileIndex = state.calls.scrollCalls.length;
        if (state.calls.changeHeightDuringScreenshotOnTile && tileIndex === state.calls.changeHeightDuringScreenshotOnTile) {
          state.windowState.pageHeight += 500;
          state.layoutMetrics.cssContentSize.height += 500;
        }
        if (state.calls.changeWidthDuringScreenshotOnTile && tileIndex === state.calls.changeWidthDuringScreenshotOnTile) {
          state.windowState.pageWidth += 120;
          state.layoutMetrics.cssContentSize.width += 120;
        }
        if ((state.calls.changeViewportDuringScreenshotOnTile && tileIndex === state.calls.changeViewportDuringScreenshotOnTile)
          || state.calls.changeViewportDuringScreenshotOnTiles.includes(tileIndex)) {
          state.windowState.viewportHeight = Math.max(200, state.windowState.viewportHeight - 100);
          state.layoutMetrics.cssVisualViewport.clientHeight = state.windowState.viewportHeight;
        }
        if (state.calls.changeDeviceScaleFactorDuringScreenshotOnTile === tileIndex) {
          state.windowState.devicePixelRatio = 2;
          state.layoutMetrics.deviceScaleFactor = 2;
        }
        if (state.calls.scrollMismatchOnTile && tileIndex === state.calls.scrollMismatchOnTile) {
          state.windowState.scrollY = Math.max(0, state.windowState.scrollY - 40);
        }
        return [{ result: structuredClone({ ...state.windowState, requestedY, moved: true }) }];
      }
      if (src.includes('scrollTo') && src.includes('original')) {
        const original = args[0] || { scrollX: 0, scrollY: 0 };
        state.calls.restoreCalls.push(structuredClone(original));
        state.windowState.scrollX = original.scrollX || 0;
        state.windowState.scrollY = original.scrollY || 0;
        return [{ result: { scrollX: state.windowState.scrollX, scrollY: state.windowState.scrollY, url: state.windowState.url } }];
      }
      throw new Error('Unexpected injected script.');
    },
  },
  debugger: {
    attach: async ({ tabId }) => {
      if (state.calls.failDebuggerAttach) throw new Error('Debugger attach failed.');
      state.calls.attachedTabs.push(tabId);
    },
    sendCommand: async ({ tabId }, method, params) => {
      if (method === 'Page.getLayoutMetrics') {
        state.calls.layoutMetricsSnapshots.push(structuredClone(state.layoutMetrics));
        return structuredClone(state.layoutMetrics);
      }
      if (method === 'Page.captureScreenshot') {
        state.calls.callSequence.push('screenshot');
        const tileIndex = state.calls.screenshotArgs.length + 1;
        state.calls.screenshotArgs.push(structuredClone(params));
        state.calls.screenshotCommandMeta.push({
          tabId,
          tileIndex,
          params: structuredClone(params),
          viewportWidth: state.windowState.viewportWidth,
          viewportHeight: state.windowState.viewportHeight,
          devicePixelRatio: state.windowState.devicePixelRatio,
        });
        if (state.calls.hangScreenshot || (state.calls.hangScreenshotOnTile && tileIndex === state.calls.hangScreenshotOnTile)) {
          return new Promise((resolve, reject) => {
            state.calls.hangScreenshotResolvers.push({ resolve, reject, tileIndex });
          });
        }
        if (state.calls.rejectScreenshotOnTile && tileIndex === state.calls.rejectScreenshotOnTile) {
          const err = state.calls.rejectScreenshotError instanceof Error ? state.calls.rejectScreenshotError : new Error('CDP screenshot rejected.');
          throw err;
        }
        if (state.calls.failScreenshot || (state.calls.failScreenshotOnTile && tileIndex === state.calls.failScreenshotOnTile)) {
          throw new Error('CDP screenshot failed.');
        }
        if (state.calls.navigateDuringScreenshotTo) {
          const tab = state.tabs.find((item) => item.id === tabId);
          tab.url = state.calls.navigateDuringScreenshotTo;
          state.page.url = state.calls.navigateDuringScreenshotTo;
          state.windowState.url = state.calls.navigateDuringScreenshotTo;
        }
        state.calls.screenshotTabs.push(tabId);
        const dpr = state.windowState.devicePixelRatio || 1;
        let width = Math.round((state.windowState.viewportWidth || 0) * dpr);
        let height = Math.round((state.windowState.viewportHeight || 0) * dpr);
        if (state.calls.bitmapSizeMismatchOnTile && tileIndex === state.calls.bitmapSizeMismatchOnTile) {
          width -= 2;
          height -= 3;
        }
        const marker = `TILE:${width}x${height}`;
        return { data: Buffer.from(marker).toString('base64') };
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
let handleBridgeMessage;
let connectCentralBridge;
let __getPendingScreenshotCommandForTest;
let __clearPendingScreenshotCommandsForTest;

before(async () => {
  globalThis.chrome = chromeMock;
  ({ handleMessage, executeCentralCaptureJob, handleBridgeMessage, connectCentralBridge, __getPendingScreenshotCommandForTest, __clearPendingScreenshotCommandsForTest } = await import('../src/background.js?capture-test'));
});

after(() => {
  delete globalThis.chrome;
});

beforeEach(() => {
  __clearPendingScreenshotCommandsForTest?.();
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
  state.layoutMetrics = {
    cssContentSize: { width: 1280, height: 2600 },
    cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
  };
  state.windowState = {
    url: gmailUrl,
    scrollX: 0,
    scrollY: 120,
    viewportWidth: 1280,
    viewportHeight: 900,
    pageWidth: 1280,
    pageHeight: 2600,
    devicePixelRatio: 1,
  };
  state.calls.queriedWindows.length = 0;
  state.calls.attachedTabs.length = 0;
  state.calls.screenshotTabs.length = 0;
  state.calls.screenshotArgs.length = 0;
  state.calls.scrollCalls.length = 0;
  state.calls.restoreCalls.length = 0;
  state.calls.detachedTabs.length = 0;
  state.calls.createdTabs = 0;
  state.calls.createdProperties.length = 0;
  state.calls.removedTabs.length = 0;
  state.calls.reloadedTabs.length = 0;
  state.calls.updatedTabs.length = 0;
  state.calls.preparedTabs.length = 0;
  state.calls.activatedTabs.length = 0;
  state.calls.callSequence.length = 0;
  state.calls.routeChangedDuringPreparation = false;
  state.calls.failScreenshot = false;
  state.calls.failScreenshotOnTile = 0;
  state.calls.failDebuggerAttach = false;
  state.calls.failTabQuery = false;
  state.calls.failTabCreate = false;
  state.calls.hangPreparation = false;
  state.calls.hangScreenshot = false;
  state.calls.hangScreenshotOnTile = 0;
  state.calls.navigateDuringScreenshotTo = undefined;
  state.calls.changeHeightDuringScreenshotOnTile = 0;
  state.calls.changeWidthDuringScreenshotOnTile = 0;
  state.calls.changeViewportDuringScreenshotOnTile = 0;
  state.calls.changeViewportDuringScreenshotOnTiles = [];
  state.calls.changeDeviceScaleFactorDuringScreenshotOnTile = 0;
  state.calls.scrollMismatchOnTile = 0;
  state.calls.bitmapSizeMismatchOnTile = 0;
  state.calls.failCreateImageBitmap = false;
  state.calls.failConvertToBlob = false;
  state.calls.screenshotCommandMeta.length = 0;
  state.calls.layoutMetricsSnapshots.length = 0;
  state.calls.stitchedDraws.length = 0;
  state.calls.hangScreenshotResolvers.length = 0;
  state.calls.rejectScreenshotOnTile = 0;
  state.calls.rejectScreenshotError = undefined;
});

function expectCaptureSucceeded(messages) {
  const result = messages.find((message) => message.type === 'JOB_RESULT');
  assert.ok(result?.result);
}

describe('existing Chrome tab capture', () => {
  it('acknowledges a bridge job as received before it enters the serial capture queue', async () => {
    const jobId = 'bridge-ack-job';
    const messages = [];
    handleBridgeMessage({ type: 'CANCEL_JOB', jobId }, () => {});
    handleBridgeMessage({
      type: 'CAPTURE_JOB',
      jobId,
      captureRequestId: 'bridge-ack-request',
      url: gmailUrl,
    }, (message) => messages.push(message));

    assert.ok(messages.some((message) => message.type === 'JOB_RECEIVED'
      && message.jobId === jobId
      && message.captureRequestId === 'bridge-ack-request'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'CANCELLED');
  });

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
      assert.deepEqual(state.calls.preparedTabs, [gmailTab.id]);
      assert.deepEqual(state.calls.activatedTabs, []);
      assert.deepEqual(state.calls.callSequence.slice(0, 2), ['prepare', 'screenshot']);
      assert.ok(state.calls.callSequence.every((stage) => stage === 'prepare' || stage === 'screenshot'));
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
      assert.deepEqual(state.calls.preparedTabs, [upworkTab.id]);
      assert.deepEqual(state.calls.activatedTabs, []);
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
      assert.deepEqual(state.calls.activatedTabs, []);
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
      assert.deepEqual(state.calls.preparedTabs, [17]);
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

    it('returns a tab-selection error when the extension cannot query central Chrome tabs', async () => {
      state.calls.failTabQuery = true;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'tab-query-failure', url: gmailUrl },
        (message) => messages.push(message),
      );

      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'TAB_SELECTION_FAILED');
      assert.deepEqual(state.calls.createdProperties, []);
      assert.deepEqual(state.calls.screenshotTabs, []);
    });

    it('reports a distinct page-preparation timeout and still returns a bridge result', async () => {
      state.calls.hangPreparation = true;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'page-preparation-timeout', captureRequestId: 'prep-timeout', timeoutMs: 3200, url: gmailUrl },
        (message) => messages.push(message),
      );

      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'TAB_PREPARATION_TIMEOUT');
      assert.deepEqual(state.calls.screenshotTabs, []);
      assert.ok(messages.some((message) => message.type === 'JOB_PROGRESS'
        && message.stage === 'page.prepare'
        && message.status === 'failed'));
    });

    it('reports a debugger attachment failure without attempting screenshot capture', async () => {
      state.calls.failDebuggerAttach = true;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'debugger-attach-failure', url: gmailUrl },
        (message) => messages.push(message),
      );

      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'DEBUGGER_ATTACH_FAILED');
      assert.deepEqual(state.calls.screenshotTabs, []);
      assert.ok(messages.some((message) => message.type === 'JOB_PROGRESS'
        && message.stage === 'debugger.attach'
        && message.status === 'failed'));
    });

    it('bounds a stuck CDP screenshot call and reports a screenshot-stage timeout', async () => {
      state.calls.hangScreenshot = true;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'screenshot-timeout', captureRequestId: 'shot-timeout', timeoutMs: 4000, url: gmailUrl },
        (message) => messages.push(message),
      );

      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_TIMEOUT');
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.ok(messages.some((message) => message.type === 'JOB_PROGRESS'
        && message.stage === 'screenshot.capture'
        && message.status === 'failed'));
      assert.equal(state.calls.screenshotArgs.length, 1);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 120 }]);
    });

    it('keeps a timed-out screenshot command tracked until it settles and blocks another command', async () => {
      state.calls.hangScreenshot = true;
      const firstMessages = [];
      await executeCentralCaptureJob(
        { jobId: 'pending-screenshot', captureRequestId: 'pending-screenshot', timeoutMs: 4000, url: gmailUrl },
        (message) => firstMessages.push(message),
      );

      assert.equal(firstMessages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_TIMEOUT');
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id)?.captureRequestId, 'pending-screenshot');

      state.calls.hangScreenshot = false;
      const secondMessages = [];
      await executeCentralCaptureJob(
        { jobId: 'blocked-screenshot', captureRequestId: 'blocked-screenshot', timeoutMs: 4000, url: gmailUrl },
        (message) => secondMessages.push(message),
      );

      assert.equal(secondMessages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_FAILED');
      assert.equal(state.calls.screenshotArgs.length, 1);
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id)?.captureRequestId, 'pending-screenshot');

      state.calls.hangScreenshotResolvers[0].resolve({ data: '' });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id), undefined);
    });

    it('does not let an older screenshot command clear a newer pending command', async () => {
      state.calls.hangScreenshot = true;
      const firstMessages = [];
      await executeCentralCaptureJob(
        { jobId: 'older-screenshot', captureRequestId: 'older-screenshot', timeoutMs: 4000, url: gmailUrl },
        (message) => firstMessages.push(message),
      );

      assert.equal(firstMessages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_TIMEOUT');
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id)?.captureRequestId, 'older-screenshot');

      __clearPendingScreenshotCommandsForTest();
      const secondMessages = [];
      await executeCentralCaptureJob(
        { jobId: 'newer-screenshot', captureRequestId: 'newer-screenshot', timeoutMs: 4000, url: gmailUrl },
        (message) => secondMessages.push(message),
      );

      assert.equal(secondMessages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_TIMEOUT');
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id)?.captureRequestId, 'newer-screenshot');

      state.calls.hangScreenshotResolvers[0].resolve({ data: '' });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id)?.captureRequestId, 'newer-screenshot');

      state.calls.hangScreenshotResolvers[1].resolve({ data: '' });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(__getPendingScreenshotCommandForTest(gmailTab.id), undefined);
    });

    it('captures a small page as a single full-page viewport capture and restores scroll', async () => {
      state.layoutMetrics = {
        cssContentSize: { width: 1200, height: 800 },
        cssVisualViewport: { clientWidth: 1200, clientHeight: 900 },
      };
      state.windowState = {
        ...state.windowState,
        url: gmailUrl,
        scrollX: 0,
        scrollY: 140,
        viewportWidth: 1200,
        viewportHeight: 900,
        pageWidth: 1200,
        pageHeight: 800,
        devicePixelRatio: 1,
      };
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'small-page', url: gmailUrl }, (message) => messages.push(message));
      const result = messages.find((message) => message.type === 'JOB_RESULT').result;
      assert.equal(state.calls.screenshotArgs.length, 1);
      assert.equal(state.calls.screenshotArgs[0].captureBeyondViewport, false);
      assert.deepEqual(state.calls.scrollCalls, [0]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 140 }]);
      assert.equal(state.windowState.scrollY, 140);
      assert.equal(result.width, 1200);
      assert.equal(result.height, 800);
      assert.match(result.dataUrl, /^data:image\/png;base64,/);
    });

    it('captures a large Gmail-like page using viewport scrolling tiles that cover the full page without gaps', async () => {
      state.layoutMetrics = {
        cssContentSize: { width: 1280, height: 9500 },
        cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
      };
      state.windowState = {
        ...state.windowState,
        scrollX: 0,
        scrollY: 75,
        viewportWidth: 1280,
        viewportHeight: 900,
        pageWidth: 1280,
        pageHeight: 9500,
        devicePixelRatio: 1,
      };
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'large-gmail', url: gmailUrl }, (message) => messages.push(message));
      const result = messages.find((message) => message.type === 'JOB_RESULT').result;
      assert.ok(state.calls.screenshotArgs.length > 1);
      assert.ok(state.calls.screenshotArgs.every((arg) => arg.captureBeyondViewport === false));
      assert.deepEqual(state.calls.scrollCalls, [0, 900, 1800, 2700, 3600, 4500, 5400, 6300, 7200, 8100, 8600]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 75 }]);
      assert.equal(state.windowState.scrollY, 75);
      assert.equal(result.width, 1280);
      assert.equal(result.height, 9500);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
    });

    it('fails the whole capture when any tile capture fails and still restores scroll', async () => {
      state.layoutMetrics = {
        cssContentSize: { width: 1280, height: 9500 },
        cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
      };
      state.windowState = {
        ...state.windowState,
        scrollY: 55,
        viewportWidth: 1280,
        viewportHeight: 900,
        pageWidth: 1280,
        pageHeight: 9500,
      };
      state.calls.failScreenshotOnTile = 2;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'tile-fails', url: gmailUrl }, (message) => messages.push(message));
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_FAILED');
      assert.equal(state.calls.screenshotArgs.length, 2);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 55 }]);
      assert.equal(state.windowState.scrollY, 55);
    });

    it('returns a clear size-limit error for oversized page dimensions', async () => {
      state.layoutMetrics = {
        cssContentSize: { width: 1280, height: 50000 },
        cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
      };
      state.windowState = {
        ...state.windowState,
        viewportWidth: 1280,
        viewportHeight: 900,
        pageWidth: 1280,
        pageHeight: 50000,
      };
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'oversized', url: gmailUrl }, (message) => messages.push(message));
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_TOO_LARGE');
      assert.deepEqual(state.calls.screenshotArgs, []);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
    });

    it('stops safely when capture hangs mid-way and restores scroll before detach', async () => {
      state.layoutMetrics = {
        cssContentSize: { width: 1280, height: 9500 },
        cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
      };
      state.windowState = {
        ...state.windowState,
        scrollY: 33,
        viewportWidth: 1280,
        viewportHeight: 900,
        pageWidth: 1280,
        pageHeight: 9500,
      };
      // Hang on tile 2 so timeout logic is exercised via a short job timeout.
      state.calls.hangScreenshotOnTile = 2;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'cancel-mid', captureRequestId: 'cancel-mid', timeoutMs: 4000, url: gmailUrl }, (message) => messages.push(message));
      const result = messages.find((message) => message.type === 'JOB_RESULT');
      assert.ok(['SCREENSHOT_CAPTURE_TIMEOUT', 'CANCELLED'].includes(result.error.code));
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.ok(state.calls.screenshotArgs.length >= 2);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 33 }]);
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
      assert.equal(state.calls.layoutMetricsSnapshots.length, 1);
    });

    it('does not capture if Gmail route changes during page preparation', async () => {
      state.tabs = [{ ...gmailTab }, { id: 2, url: 'http://localhost:5173/', active: true }];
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
      state.calls.routeChangedDuringPreparation = true;
      const messages = [];
      await executeCentralCaptureJob(
        { jobId: 'preparation-route-race', url: gmailUrl, captureMode: 'CURRENT_PAGE' },
        (message) => messages.push(message),
      );

      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'TARGET_MISMATCH');
      assert.deepEqual(state.calls.screenshotTabs, []);
      assert.deepEqual(state.calls.updatedTabs, []);
      assert.deepEqual(state.calls.removedTabs, []);
    });

    it('tolerates slight CDP-vs-DOM dimension differences using DOM as authoritative size', async () => {
      // CDP says 2598, DOM says 2600; should not fail and should capture full DOM height.
      state.layoutMetrics = {
        cssContentSize: { width: 1279, height: 2598 },
        cssVisualViewport: { clientWidth: 1280, clientHeight: 900 },
      };
      state.windowState = {
        ...state.windowState,
        scrollY: 10,
        viewportWidth: 1280,
        viewportHeight: 900,
        pageWidth: 1280,
        pageHeight: 2600,
        devicePixelRatio: 1,
      };
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'dim-tolerance', captureRequestId: 'dim-tolerance', url: gmailUrl }, (message) => messages.push(message));
      const result = messages.find((message) => message.type === 'JOB_RESULT').result;
      assert.ok(result);
      assert.equal(result.width, 1280);
      assert.equal(result.height, 2600);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 10 }]);
    });

    it('re-measures page height and retries with a fresh tile set when it changes', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 20, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.changeHeightDuringScreenshotOnTile = 2;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'height-change', captureRequestId: 'height-change', url: gmailUrl }, (message) => messages.push(message));
      const out = messages.find((message) => message.type === 'JOB_RESULT');
      assert.ok(out.result);
      assert.equal(out.result.height, 3100);
      assert.equal(state.calls.layoutMetricsSnapshots.length, 2);
      assert.equal(state.calls.layoutMetricsSnapshots[1].cssContentSize.height, 3100);
      assert.equal(state.calls.screenshotArgs.length, 5);
      assert.equal(state.calls.stitchedDraws.length, 1);
      assert.equal(state.calls.stitchedDraws[0].length, 4);
      assert.deepEqual(state.calls.stitchedDraws[0].map((draw) => draw.y), [0, 900, 1800, 2200]);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 20 }]);
    });

    it('re-measures page width and retries when it changes before the first tile', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 0, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.changeWidthDuringScreenshotOnTile = 1;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'width-change', captureRequestId: 'width-change', url: gmailUrl }, (message) => messages.push(message));
      const out = messages.find((message) => message.type === 'JOB_RESULT');
      assert.ok(out.result);
      assert.equal(out.result.width, 1400);
      assert.equal(state.calls.layoutMetricsSnapshots.length, 2);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
    });

    it('fails when scroll position does not reach requested position', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 0, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.scrollMismatchOnTile = 2;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'scroll-mismatch', captureRequestId: 'scroll-mismatch', url: gmailUrl }, (message) => messages.push(message));
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_FAILED');
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
    });

    it('re-measures viewport dimensions and discards tiles from the first attempt', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 0, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.changeViewportDuringScreenshotOnTile = 2;
      state.calls.changeDeviceScaleFactorDuringScreenshotOnTile = 2;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'viewport-change', captureRequestId: 'viewport-change', url: gmailUrl }, (message) => messages.push(message));
      const out = messages.find((message) => message.type === 'JOB_RESULT');
      assert.ok(out.result);
      assert.equal(state.calls.layoutMetricsSnapshots.length, 2);
      assert.equal(state.calls.layoutMetricsSnapshots[1].cssVisualViewport.clientHeight, 800);
      assert.equal(state.calls.layoutMetricsSnapshots[1].deviceScaleFactor, 2);
      assert.equal(state.calls.screenshotCommandMeta[0].viewportHeight, 900);
      assert.ok(state.calls.screenshotCommandMeta.slice(1).every((meta) => meta.viewportHeight === 800 && meta.devicePixelRatio === 2));
      assert.equal(state.calls.stitchedDraws.length, 1);
      assert.equal(state.calls.stitchedDraws[0].length, 4);
      assert.ok(state.calls.stitchedDraws[0].every((draw) => draw.bitmapWidth === 2560 && draw.bitmapHeight === 1600));
      assert.deepEqual(state.calls.stitchedDraws[0].map((draw) => draw.y), [0, 800, 1600, 1800]);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 0 }]);
    });

    it('fails cleanly without a second retry when dimensions change during the retry', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 25, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.changeViewportDuringScreenshotOnTiles = [2, 4];
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'viewport-change-twice', captureRequestId: 'viewport-change-twice', url: gmailUrl }, (message) => messages.push(message));
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_DIMENSIONS_CHANGED');
      assert.equal(state.calls.layoutMetricsSnapshots.length, 2);
      assert.equal(state.calls.screenshotArgs.length, 2);
      assert.equal(state.calls.stitchedDraws.length, 0);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 25 }]);
    });

    it('fails when screenshot bitmap dimensions do not match DPR expectations', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 0, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600, devicePixelRatio: 2 };
      state.calls.bitmapSizeMismatchOnTile = 1;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'bitmap-mismatch', captureRequestId: 'bitmap-mismatch', url: gmailUrl }, (message) => messages.push(message));
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_FAILED');
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
    });

    it('fails when tile decode/stitching fails', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 0, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.failCreateImageBitmap = true;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'stitch-fail', captureRequestId: 'stitch-fail', url: gmailUrl }, (message) => messages.push(message));
      const out = messages.find((message) => message.type === 'JOB_RESULT');
      assert.equal(out.error.code, 'SCREENSHOT_CAPTURE_FAILED');
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 0 }]);
    });

    it('reports tile capture failure and still detaches/restores', async () => {
      state.layoutMetrics = { cssContentSize: { width: 1280, height: 2600 }, cssVisualViewport: { clientWidth: 1280, clientHeight: 900 } };
      state.windowState = { ...state.windowState, scrollY: 5, viewportWidth: 1280, viewportHeight: 900, pageWidth: 1280, pageHeight: 2600 };
      state.calls.failScreenshotOnTile = 1;
      const messages = [];
      await executeCentralCaptureJob({ jobId: 'tile-capture-fail', captureRequestId: 'tile-capture-fail', url: gmailUrl }, (message) => messages.push(message));
      assert.equal(messages.find((message) => message.type === 'JOB_RESULT').error.code, 'SCREENSHOT_CAPTURE_FAILED');
      assert.deepEqual(state.calls.restoreCalls, [{ scrollX: 0, scrollY: 5 }]);
      assert.deepEqual(state.calls.detachedTabs, [gmailTab.id]);
      // ensure stage diagnostics include errorCode
      assert.ok(messages.some((m) => m.stage === 'screenshot.capture.tile' && m.status === 'failed' && m.errorCode === 'SCREENSHOT_CAPTURE_FAILED'));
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
      assert.match(result.result.dataUrl, /^data:image\/png;base64,/);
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
    assert.match(result.dataUrl, /^data:image\/png;base64,/);
    assert.deepEqual(state.calls.queriedWindows, [{ currentWindow: true }]);
    assert.deepEqual(state.calls.attachedTabs, [gmailTab.id]);
    assert.ok(state.calls.screenshotTabs.length >= 1);
    assert.ok(state.calls.screenshotTabs.every((id) => id === gmailTab.id));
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
    assert.ok(state.calls.screenshotTabs.length >= 1);
    assert.ok(state.calls.screenshotTabs.every((id) => id === gmailTab.id));
    assert.deepEqual(state.calls.reloadedTabs, []);
    assert.deepEqual(state.calls.updatedTabs, []);
    assert.equal(gmailTab.url, originalUrl);
  });

});
