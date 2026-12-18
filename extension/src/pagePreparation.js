export async function preparePageInDocument(options = {}) {
  const startedAt = Date.now();
  const maxDurationMs = Math.min(Math.max(options.maxDurationMs || 30000, 100), 30000);
  const deadline = startedAt + maxDurationMs;
  const maxExpansions = Math.min(options.maxExpansions || 40, 40);
  const maxPageHeight = Math.min(options.maxPageHeight || 40000, 40000);
  const maxScrollSteps = Math.min(options.maxScrollSteps || 50, 50);
  const routeAtStart = location.href;
  const originalScroll = { x: window.scrollX, y: window.scrollY };
  const warnings = [];
  const stats = {
    detected: 0,
    expanded: 0,
    skippedUnsafe: 0,
    skippedUnsupported: 0,
    scrollSteps: 0,
    images: 0,
    imagesLoaded: 0,
    imagesFailed: 0,
    imagesPending: 0,
    imageDecodeFailures: 0,
    stabilized: false,
    timedOut: false,
    routeChanged: false,
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(ms, deadline - Date.now()))));
  const hasTime = () => Date.now() < deadline;
  const isGmail = location.hostname === 'mail.google.com';
  const destructiveAction = /\b(?:purchase|payment|pay|checkout|buy|order|submit|send|delete|remove|close|logout|login|follow|connect|accept|reject|confirm|save|cancel|archive|report|block|share|reply|forward|publish|post|subscribe|unsubscribe|invite|join|approve|decline|continue|next|finish|complete|sign|navigate|navigation|inbox|compose|star|spam|trash|mark|menu|menus|action|actions|option|options|setting|settings|account|profile|dropdown|toolbar|preference|filter|sort|cart|billing|transfer|donate|reserve|book|download|upload)\b|\b(?:log|sign)\s+(?:in|out)\b/i;
  const disclosureLabel = /\b(?:show|see|read|view)\s+(?:more|less|details|full|entire|all)\b|\bexpand(?:\s+(?:section|content|message|details))?\b|\bshow\s+trimmed\s+content\b/i;
  const collectCandidates = () => new Set([
    ...document.querySelectorAll('details:not([open])'),
    ...document.querySelectorAll(
      'button, [role="button"], [aria-expanded="false"], [data-bs-toggle="collapse"], [data-toggle="collapse"], a[aria-expanded="false"], a[data-bs-toggle="collapse"], a[data-toggle="collapse"], button[class*="toggle"], [role="button"][class*="toggle"], button[data-test*="toggle"], [role="button"][data-test*="toggle"], button[data-testid*="toggle"], [role="button"][data-testid*="toggle"]',
    ),
  ]);
  const candidates = collectCandidates();
  stats.detected = candidates.size;

  const labelOf = (element) => [
    element.innerText,
    element.textContent,
    element.getAttribute('aria-label'),
    element.getAttribute('title'),
  ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const isVisible = (element) => {
    for (let node = element; node instanceof HTMLElement; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (node.hidden || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const hasSemanticDisclosureMarker = (element) => {
    const marker = [
      typeof element.className === 'string' ? element.className : '',
      element.getAttribute('data-test') || '',
      element.getAttribute('data-testid') || '',
    ].join(' ');
    return /(?:section|accordion|collapse|expand)[-_]?(?:toggle|trigger)/i.test(marker);
  };

  const hasSemanticSectionContainer = (element) => {
    let ancestor = element.parentElement;
    let depth = 0;

    while (ancestor && depth < 3) {
      const marker = [
        ancestor.getAttribute('data-test') || '',
        ancestor.getAttribute('data-testid') || '',
        typeof ancestor.className === 'string' ? ancestor.className : '',
      ].join(' ');

      if (/(?:^|[-_\s])section(?:$|[-_\s])/i.test(marker)) return true;

      ancestor = ancestor.parentElement;
      depth += 1;
    }

    return false;
  };

  const getControlledTargets = (element) => {
    const targets = [];
    const ids = (element.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean);

    for (const id of ids) {
      const target = document.getElementById(id);
      if (target) targets.push(target);
    }

    for (const selector of [
      element.getAttribute('data-bs-target'),
      element.getAttribute('data-target'),
    ]) {
      if (!selector) continue;
      try {
        targets.push(...document.querySelectorAll(selector));
      } catch {
        continue;
      }
    }

    const href = element.getAttribute('href');
    if (href && href.startsWith('#') && href.length > 1) {
      try {
        const id = decodeURIComponent(href.slice(1));
        const target = document.getElementById(id);
        if (target) targets.push(target);
      } catch {
        // Ignore malformed URL fragments.
      }
    }

    // Infer adjacent panels only for explicitly semantic disclosure controls.
    if (hasSemanticDisclosureMarker(element)) {
      for (const adjacent of [
        element.nextElementSibling,
        element.parentElement?.nextElementSibling,
      ]) {
        if (!adjacent || adjacent.matches(
          'button, a, input, textarea, select, [role="button"]'
        )) continue;

        targets.push(adjacent);
      }
    }

    return [...new Set(targets)];
  };
  const isCollapsedTarget = (target) => {
    const style = window.getComputedStyle(target);
    const classes = target.classList;
    const isMenuSurface = target.matches('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="combobox"]')
      || Boolean(target.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="combobox"]'));
    return !isMenuSurface && (target.hidden
      || target.getAttribute('aria-hidden') === 'true'
      || target.dataset.state === 'closed'
      || target.dataset.bsState === 'collapsed'
      || (classes.contains('collapse') && !classes.contains('show'))
      || classes.contains('is-collapsed')
      || classes.contains('collapsed')
      || classes.contains('is-hidden')
      || style.display === 'none'
      || style.visibility === 'hidden');
  };
  const isSafeGmailContentControl = (element, label) => !isGmail
    || (Boolean(element.closest('.adn, [data-legacy-message-id], [data-message-id]'))
      && disclosureLabel.test(label));
  const waitForAnimations = async (limitMs) => {
    if (!document.getAnimations || !hasTime()) return;
    const animations = document.getAnimations({ subtree: true });
    if (!animations.length) return;
    await Promise.race([
      Promise.all(animations.map((animation) => animation.finished.catch(() => undefined))),
      wait(Math.min(limitMs, deadline - Date.now())),
    ]);
  };

  try {
    const processedCandidates = new Set();
    for (let pass = 0; pass < 3; pass += 1) {
      let candidatesRemain = false;
      for (const element of collectCandidates()) {
        if (processedCandidates.has(element)) continue;
        if (location.href !== routeAtStart) {
          stats.routeChanged = true;
          break;
        }
        if (stats.expanded >= maxExpansions || !hasTime()) {
          candidatesRemain = true;
          break;
        }
        processedCandidates.add(element);
        const isDetails = element instanceof HTMLDetailsElement;
        const label = labelOf(isDetails ? element.querySelector('summary') || element : element);
        if (destructiveAction.test(label)) {
          stats.skippedUnsafe += 1;
          continue;
        }
        if (!isVisible(element) || (isGmail && !isSafeGmailContentControl(element, label))) {
          stats.skippedUnsupported += 1;
          continue;
        }
        if (isDetails) {
          if (!element.querySelector('summary')) {
            stats.skippedUnsupported += 1;
            continue;
          }
          element.open = true;
          stats.expanded += 1;
          continue;
        }
        if (element.tagName === 'SUMMARY') {
          stats.skippedUnsupported += 1;
          continue;
        }

        const isAnchor = element.tagName === 'A';
        const isButton = element.tagName === 'BUTTON'
          || element.getAttribute('role') === 'button';

        if (!isAnchor && !isButton) {
          stats.skippedUnsupported += 1;
          continue;
        }

        const targets = getControlledTargets(element);
        const bootstrapCollapse = element.getAttribute('data-bs-toggle') === 'collapse'
          || element.getAttribute('data-toggle') === 'collapse';
        const hasCollapsedTarget = targets.some(isCollapsedTarget);

        if (element.closest('form, input, textarea, select, [contenteditable="true"], [data-navigate], [data-router-link]')
          || element.disabled
          || element.hasAttribute('aria-haspopup')
          || element.getAttribute('role') === 'tab'
          || element.getAttribute('aria-expanded') === 'true') {
          stats.skippedUnsafe += 1;
          continue;
        }

        if (isAnchor) {
          const href = element.getAttribute('href') || '';
          const isLocalFragment = href.startsWith('#') && href.length > 1;
          const hasNavigationBehavior = element.hasAttribute('target')
            || element.hasAttribute('download')
            || element.getAttribute('role') === 'link';

          if (!bootstrapCollapse || !isLocalFragment || hasNavigationBehavior || !hasCollapsedTarget) {
            stats.skippedUnsupported += 1;
            continue;
          }
        }

        const explicitDisclosure = element.getAttribute('aria-expanded') === 'false'
          && hasCollapsedTarget;
        const controlledDisclosure = hasCollapsedTarget
          && (element.hasAttribute('aria-controls') || bootstrapCollapse);
        const semanticDisclosure = hasSemanticDisclosureMarker(element)
          && (hasCollapsedTarget || hasSemanticSectionContainer(element));
        const labeledDisclosure = disclosureLabel.test(label);

        if (isAnchor
          ? !(bootstrapCollapse && hasCollapsedTarget)
          : !(explicitDisclosure || controlledDisclosure || semanticDisclosure
            || (labeledDisclosure && !bootstrapCollapse))) {
          stats.skippedUnsupported += 1;
          continue;
        }

        // Preserve the page's click handlers while preventing an anchor's
        // default hash navigation if its collapse handler does not intercept it.
        if (isAnchor) {
          element.addEventListener('click', (event) => event.preventDefault(), { once: true });
        }

        const expansionStartedAt = Date.now();
        element.click();
        stats.expanded += 1;
        await wait(100);
        const beforeAnimationWait = Date.now();
        await waitForAnimations(700);
        console.info('[page-preparation] expansion', {
          count: stats.expanded,
          label: label.slice(0, 100),
          clickAndInitialWaitMs: beforeAnimationWait - expansionStartedAt,
          animationWaitMs: Date.now() - beforeAnimationWait,
          totalElapsedMs: Date.now() - startedAt,
          remainingMs: deadline - Date.now(),
        });
      }
      if (stats.routeChanged || candidatesRemain) break;
      const currentCandidates = collectCandidates();
      if (![...currentCandidates].some((element) => !processedCandidates.has(element))) break;
    }

    stats.detected = new Set([...processedCandidates, ...collectCandidates()]).size;
    stats.skippedUnsupported += stats.detected - processedCandidates.size;
    stats.routeChanged = location.href !== routeAtStart;
    if (stats.routeChanged) warnings.push('The page route changed during content expansion; capture was stopped to avoid capturing another page.');

    if (!stats.routeChanged && hasTime()) {
      await Promise.race([
        document.fonts?.ready || Promise.resolve(),
        wait(Math.min(1200, deadline - Date.now())),
      ]);
      const viewportHeight = window.innerHeight || 900;
      const step = Math.max(400, Math.floor(viewportHeight * 0.8));
      const scrollDeadline = Math.min(deadline, Date.now() + 10000);
      let y = 0;
      while (
        Date.now() < scrollDeadline
        && stats.scrollSteps < maxScrollSteps
        && y < Math.min(document.documentElement.scrollHeight, maxPageHeight)
      ) {
        window.scrollTo(originalScroll.x, y);
        stats.scrollSteps += 1;
        await wait(100);
        y += step;
        if (location.href !== routeAtStart) {
          stats.routeChanged = true;
          break;
        }
      }
      if (document.documentElement.scrollHeight > maxPageHeight) {
        warnings.push(`Page exceeds the ${maxPageHeight}px preparation limit; the screenshot may be clipped.`);
      }
      if (stats.scrollSteps >= maxScrollSteps) warnings.push('The scroll preparation step limit was reached.');
    }

    await waitForAnimations(800);
    const imageDeadline = Math.min(deadline, Date.now() + 5000);
    const images = Array.from(document.images);
    stats.images = images.length;
    for (const image of images) {
      if (Date.now() >= imageDeadline) break;
      if (image.loading === 'lazy') image.loading = 'eager';
      if (!image.complete) {
        await Promise.race([
          new Promise((resolve) => {
            image.addEventListener('load', resolve, { once: true });
            image.addEventListener('error', resolve, { once: true });
          }),
          wait(Math.min(700, imageDeadline - Date.now())),
        ]);
      }
      if (typeof image.decode === 'function') {
        try {
          await Promise.race([image.decode(), wait(Math.min(300, imageDeadline - Date.now()))]);
        } catch {
          stats.imageDecodeFailures += 1;
        }
      }
    }
    stats.imagesLoaded = images.filter((image) => image.complete && image.naturalWidth > 0).length;
    stats.imagesFailed = images.filter((image) => image.complete && image.naturalWidth === 0).length;
    stats.imagesPending = images.filter((image) => !image.complete).length;
    // if (stats.imagesPending || stats.imagesFailed || stats.imageDecodeFailures) {
    //   warnings.push(`${stats.imagesPending} image(s) remained pending, ${stats.imagesFailed} image(s) failed to load, and ${stats.imageDecodeFailures} image(s) could not be decoded.`);
    // }

    let previousSize = '';
    let stableSamples = 0;
    const stabilizationDeadline = Math.min(deadline, Date.now() + 1800);
    while (Date.now() < stabilizationDeadline && stableSamples < 3) {
      await wait(200);
      const size = `${document.documentElement.scrollWidth}:${document.documentElement.scrollHeight}`;
      stableSamples = size === previousSize ? stableSamples + 1 : 0;
      previousSize = size;
    }
    stats.stabilized = stableSamples >= 3;
    // if (!stats.stabilized) warnings.push('Page layout was still changing when the screenshot was captured.');
    if (Date.now() >= deadline) {
      stats.timedOut = true;
      // warnings.push('Page preparation reached its time limit; capture continued with the prepared content.');
    }
  } finally {
    if (location.href === routeAtStart) window.scrollTo(originalScroll.x, originalScroll.y);
  }

  // if (stats.skippedUnsafe || stats.skippedUnsupported) {
  //   warnings.push(`${stats.skippedUnsafe + stats.skippedUnsupported} expandable item(s) were left unchanged as unsafe or unsupported.`);
  // }
  const result = {
    width: Math.max(document.body?.scrollWidth || 0, document.documentElement.scrollWidth || 0, window.innerWidth || 0),
    height: Math.max(document.body?.scrollHeight || 0, document.documentElement.scrollHeight || 0),
    warnings,
    stats: { ...stats, durationMs: Date.now() - startedAt },
  };
  return result;
}
