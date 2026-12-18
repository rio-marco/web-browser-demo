import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import { preparePageInDocument } from '../src/pagePreparation.js';

function createPage(html, url = 'https://example.com/', options = {}) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  const { window } = dom;
  const scrolls = [];

  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return this.hidden
        ? { width: 0, height: 0 }
        : { width: 200, height: 40, top: 0, left: 0, right: 200, bottom: 40 };
    },
  });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });
  Object.defineProperty(window, 'scrollX', { configurable: true, value: 4 });
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 120 });
  Object.defineProperty(window.document.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => options.pageHeight || 1200,
  });
  Object.defineProperty(window.document.documentElement, 'scrollWidth', {
    configurable: true,
    get: () => 1280,
  });
  Object.defineProperty(window.document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
  window.scrollTo = (x, y) => scrolls.push([x, y]);

  const run = (runOptions = options) => prepareWithExistingDom(dom, runOptions);
  return { dom, run, scrolls };
}

async function prepareWithExistingDom(dom, options = {}) {
  const { window } = dom;
  const globals = ['window', 'document', 'location', 'HTMLElement', 'HTMLDetailsElement'];
  const previous = new Map(globals.map((name) => [name, globalThis[name]]));
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.location = window.location;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.HTMLDetailsElement = window.HTMLDetailsElement;
  try {
    return await preparePageInDocument(options);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

describe('generic page preparation', () => {
  it('opens native details disclosures without clicking action controls', async () => {
    const { dom, run } = createPage('<details><summary>More details</summary><p>Hidden copy</p></details>');
    const result = await run();
    assert.equal(dom.window.document.querySelector('details').open, true);
    assert.equal(result.stats.expanded, 1);
    assert.equal(result.stats.detected, 1);
    dom.window.close();
  });

  it('expands closed ARIA accordion controls and controlled panels', async () => {
    const { dom, run } = createPage(
      '<button aria-expanded="false" aria-controls="panel">Section one</button><div id="panel" hidden>Panel text</div>',
    );
    const button = dom.window.document.querySelector('button');
    const panel = dom.window.document.querySelector('#panel');
    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
      panel.hidden = false;
    });

    const prepared = await run();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.hidden, false);
    assert.equal(prepared.stats.expanded, 1);
    dom.window.close();
  });

  it('uses a Bootstrap collapse button interaction for a closed panel', async () => {
    const { dom, run } = createPage(
      '<button data-bs-toggle="collapse" data-bs-target="#panel">Section</button><div id="panel" class="collapse">Panel</div>',
    );
    const button = dom.window.document.querySelector('button');
    const panel = dom.window.document.querySelector('#panel');
    button.addEventListener('click', () => panel.classList.add('show'));

    const result = await run();
    assert.equal(panel.classList.contains('show'), true);
    assert.equal(result.stats.expanded, 1);
    dom.window.close();
  });

  it('expands a semantic section toggle when its adjacent panel is collapsed', async () => {
    const { dom, run } = createPage(
      '<div class="section-heading"><button class="section-toggle" data-test="activity-section-toggle" type="button"></button></div><div id="section-panel" class="collapsed" hidden>Hidden content</div>',
    );
    const button = dom.window.document.querySelector('button.section-toggle');
    const panel = dom.window.document.querySelector('#section-panel');
    let clicks = 0;

    button.addEventListener('click', () => {
      clicks += 1;
      panel.hidden = false;
      panel.classList.remove('collapsed');
    });

    const result = await run();

    assert.equal(clicks, 1);
    assert.equal(panel.hidden, false);
    assert.equal(result.stats.expanded, 1);
    dom.window.close();
  });

  it('clicks a semantic section toggle inside a marked section container without an adjacent panel', async () => {
    const { dom, run } = createPage(
      '<div data-test="activity-job-section"><div class="section-heading"><div>Bid range</div><button class="section-toggle" data-test="activity-section-toggle" type="button"></button></div><!----></div>',
    );
    const button = dom.window.document.querySelector('button.section-toggle');
    let clicks = 0;

    button.addEventListener('click', () => {
      clicks += 1;
      button.setAttribute('aria-expanded', 'true');
    });

    const result = await run();

    assert.equal(clicks, 1);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(result.stats.expanded, 1);
    dom.window.close();
  });

  it('does not click a semantic toggle outside a marked section container without a collapsed panel', async () => {
    const { dom, run } = createPage(
      '<div><button class="section-toggle" data-test="activity-section-toggle" type="button"></button></div>',
    );
    let clicks = 0;
    dom.window.document.querySelector('button').addEventListener('click', () => {
      clicks += 1;
    });

    const result = await run();

    assert.equal(clicks, 0);
    assert.equal(result.stats.expanded, 0);
    dom.window.close();
  });

  it('does not click semantic toggles without a verifiably collapsed adjacent panel', async () => {
    const { dom, run } = createPage(
      '<button class="section-toggle" data-test="activity-section-toggle" type="button"></button><div class="section-content">Already visible</div>',
    );
    let clicks = 0;
    dom.window.document.querySelector('button').addEventListener('click', () => {
      clicks += 1;
    });

    const result = await run();

    assert.equal(clicks, 0);
    assert.equal(result.stats.expanded, 0);
    dom.window.close();
  });

  it('does not click unrelated menu-toggle buttons', async () => {
    const { dom, run } = createPage(
      '<button class="menu-toggle" type="button">Open menu</button><div hidden>Menu content</div>',
    );
    let clicks = 0;
    dom.window.document.querySelector('button').addEventListener('click', () => {
      clicks += 1;
    });

    const result = await run();

    assert.equal(clicks, 0);
    assert.equal(result.stats.expanded, 0);
    dom.window.close();
  });

  it('expands Bootstrap 3/4 anchor collapse triggers using href fragments', async () => {
    const { dom, run } = createPage(
      '<a href="#panel" data-toggle="collapse" aria-expanded="false">Section</a><div id="panel" class="collapse">Panel</div>',
    );
    const anchor = dom.window.document.querySelector('a');
    const panel = dom.window.document.querySelector('#panel');
    let clicks = 0;

    anchor.addEventListener('click', () => {
      clicks += 1;
      panel.classList.add('show');
    });

    const originalUrl = dom.window.location.href;
    const result = await run();

    assert.equal(clicks, 1);
    assert.equal(panel.classList.contains('show'), true);
    assert.equal(dom.window.location.href, originalUrl);
    assert.equal(result.stats.expanded, 1);
    dom.window.close();
  });

  it('expands Bootstrap 5 anchor collapse triggers using href fragments', async () => {
    const { dom, run } = createPage(
      '<a href="#panel" data-bs-toggle="collapse" aria-expanded="false">Section</a><div id="panel" class="collapse">Panel</div>',
    );
    const anchor = dom.window.document.querySelector('a');
    const panel = dom.window.document.querySelector('#panel');

    anchor.addEventListener('click', () => panel.classList.add('show'));

    const result = await run();

    assert.equal(panel.classList.contains('show'), true);
    assert.equal(dom.window.location.href, 'https://example.com/');
    assert.equal(result.stats.expanded, 1);
    dom.window.close();
  });

  it('does not click Bootstrap anchors with missing or invalid collapse targets', async () => {
    const { dom, run } = createPage(
      '<a href="#missing" data-bs-toggle="collapse">Missing</a><a href="#%E0%A4%A" data-toggle="collapse">Invalid</a>',
    );
    let clicks = 0;

    dom.window.document.querySelectorAll('a').forEach((anchor) => {
      anchor.addEventListener('click', () => { clicks += 1; });
    });

    const result = await run();

    assert.equal(clicks, 0);
    assert.equal(result.stats.expanded, 0);
    dom.window.close();
  });

  it('never clicks external navigation anchors even when marked as collapse triggers', async () => {
    const { dom, run } = createPage(
      '<a href="https://other.example.com/page" data-toggle="collapse">External</a>',
    );
    let clicks = 0;

    dom.window.document.querySelector('a').addEventListener('click', () => {
      clicks += 1;
    });

    const originalUrl = dom.window.location.href;
    const result = await run();

    assert.equal(clicks, 0);
    assert.equal(dom.window.location.href, originalUrl);
    assert.equal(result.stats.expanded, 0);
    dom.window.close();
  });

  it('handles clearly labeled Read More controls without expanding arbitrary buttons', async () => {
    const { dom, run } = createPage('<button>Read more</button><button>Options</button>');
    let readMoreClicks = 0;
    let optionsClicks = 0;
    dom.window.document.querySelectorAll('button')[0].addEventListener('click', () => { readMoreClicks += 1; });
    dom.window.document.querySelectorAll('button')[1].addEventListener('click', () => { optionsClicks += 1; });

    const result = await run();
    assert.equal(readMoreClicks, 1);
    assert.equal(optionsClicks, 0);
    assert.equal(result.stats.expanded, 1);
    assert.equal(result.stats.skippedUnsafe, 1);
    dom.window.close();
  });

  it('rechecks the page for disclosure controls rendered by earlier expansions', async () => {
    const { dom, run } = createPage('<button id="first">Show more</button>');
    let nestedClicks = 0;
    dom.window.document.querySelector('#first').addEventListener('click', () => {
      const nested = dom.window.document.createElement('button');
      nested.textContent = 'Read more';
      nested.addEventListener('click', () => { nestedClicks += 1; });
      dom.window.document.body.append(nested);
    });

    const result = await run();
    assert.equal(nestedClicks, 1);
    assert.equal(result.stats.expanded, 2);
    assert.equal(result.stats.detected, 2);
    dom.window.close();
  });

  it('never clicks destructive controls or submits forms', async () => {
    const { dom, run } = createPage(
      '<button aria-expanded="false" aria-controls="p1">Delete</button><button aria-expanded="false" aria-controls="p2">Pay now</button><form><button type="submit">Show more</button></form><div id="p1" hidden></div><div id="p2" hidden></div>',
    );
    let clicks = 0;
    let submits = 0;
    dom.window.document.querySelectorAll('button').forEach((button) => button.addEventListener('click', () => { clicks += 1; }));
    dom.window.document.querySelector('form').addEventListener('submit', (event) => {
      event.preventDefault();
      submits += 1;
    });

    const prepared = await run();
    assert.equal(clicks, 0);
    assert.equal(submits, 0);
    assert.equal(prepared.stats.skippedUnsafe, 3);
    assert.equal(prepared.stats.detected, 3);
    dom.window.close();
  });

  it('keeps Gmail expansion inside the open message and preserves the SPA route', async () => {
    const messageUrl = 'https://mail.google.com/mail/u/0/#inbox/message-id';
    const { dom, run } = createPage(
      '<div class="adn"><button>Show more</button></div><button id="inbox" aria-expanded="false" aria-controls="nav">Inbox</button><div id="nav" hidden></div>',
      messageUrl,
    );
    let messageClicks = 0;
    let navigationClicks = 0;
    dom.window.document.querySelector('.adn button').addEventListener('click', () => { messageClicks += 1; });
    dom.window.document.querySelector('#inbox').addEventListener('click', () => {
      navigationClicks += 1;
      dom.window.history.pushState({}, '', '#inbox/another-message');
    });

    const result = await run();
    assert.equal(messageClicks, 1);
    assert.equal(navigationClicks, 0);
    assert.equal(dom.window.location.href, messageUrl);
    assert.equal(result.stats.routeChanged, false);
    dom.window.close();
  });

  it('loads lazy images, scrolls within configured limits, restores scroll, and waits for stable layout', async () => {
    const { dom, run, scrolls } = createPage(
      '<img id="lazy" loading="lazy" src="image.png">',
      'https://example.com/',
      { pageHeight: 3000, maxPageHeight: 2500, maxScrollSteps: 3 },
    );
    const image = dom.window.document.querySelector('#lazy');
    let imageLoading = 'lazy';
    Object.defineProperty(image, 'loading', {
      configurable: true,
      get: () => imageLoading,
      set: (value) => { imageLoading = value; },
    });
    Object.defineProperty(image, 'complete', { configurable: true, value: true });
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 640 });
    const prepared = await run({ pageHeight: 3000, maxPageHeight: 2500, maxScrollSteps: 3 });

    assert.equal(imageLoading, 'eager');
    assert.equal(prepared.stats.imagesLoaded, 1);
    assert.equal(prepared.stats.scrollSteps, 3);
    assert.equal(prepared.stats.stabilized, true);
    assert.ok(scrolls.some(([, y]) => y > 120));
    assert.deepEqual(scrolls.at(-1), [4, 120]);
    assert.ok(prepared.height >= 1200);
    dom.window.close();
  });

  it('returns at the preparation time limit instead of waiting indefinitely', async () => {
    const started = Date.now();
    const { dom, run } = createPage('<div>Long page</div>', 'https://example.com/', {
      maxDurationMs: 100,
      pageHeight: 40000,
      maxScrollSteps: 50,
    });
    const result = await run();
    assert.equal(result.stats.timedOut, true);
    assert.ok(Date.now() - started < 1000);
    dom.window.close();
  });
});
