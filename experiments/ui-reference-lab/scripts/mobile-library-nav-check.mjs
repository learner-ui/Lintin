import assert from 'node:assert/strict';

function readNav() {
  const header = document.querySelector('.library-index-shell .library-section-header');
  const origin = header.getBoundingClientRect();
  const controls = [...document.querySelector('.library-index-shell').querySelectorAll('.episodes-status-toolbar,.episode-filter-row,.episode-search-row')];
  return [header, ...header.querySelectorAll('*'), ...controls.flatMap(control => [control, ...control.querySelectorAll('*')])].map(node => {
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    // Only this imported CSS Module class differs by bundler hash; computed style stays exact.
    const className = node.classList.contains('library-refresh') ? 'library-refresh [refresh-module]' : node.getAttribute('class');
    return { tag: node.tagName, className, text: node.childElementCount ? null : node.textContent,
      x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height,
      display: style.display, font: style.fontFamily, fontSize: style.fontSize, lineHeight: style.lineHeight,
      color: style.color, background: style.backgroundColor, padding: style.padding,
      gap: style.gap, radius: style.borderRadius, transition: style.transition };
  });
}

export async function verifyLibraryNav(page) {
  const reference = await page.context().newPage();
  try {
    await reference.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    // Explicit isolated Web build: never normalize a broken/stale production stylesheet baseline.
    await reference.goto(`${process.env.LINTIN_WEB_REFERENCE_ORIGIN || 'http://127.0.0.1:3419'}/dashboard/episodes`);
    // Next streaming can temporarily include a hidden pre-hydration duplicate outside the shell.
    await reference.locator('.library-index-shell .library-section-header').waitFor();
    await reference.locator('.library-index-shell .episodes-status-toolbar .library-refresh[aria-busy="false"]').waitFor();
    await page.locator('.library-index-shell .episodes-status-toolbar .library-refresh[aria-busy="false"]').waitFor();
    await reference.evaluate(() => document.fonts.ready);
    assert.equal(await reference.locator('.page-frame').evaluate(node => getComputedStyle(node).boxSizing), 'border-box', 'Web baseline must load its foundation styles');
    await page.evaluate(() => document.fonts.ready);
    const baseline = await reference.evaluate(readNav);
    const actual = await page.evaluate(readNav);
    assert.equal(actual.length, baseline.length);
    let maximumDifference = 0;
    for (let i = 0; i < actual.length; i++) for (const key of Object.keys(actual[i])) {
      if (typeof actual[i][key] === 'number') {
        const difference = Math.abs(actual[i][key] - baseline[i][key]);
        maximumDifference = Math.max(maximumDifference, difference);
        assert.ok(difference < 0.6, `nav ${i}.${key}: ${actual[i][key]} vs ${baseline[i][key]}`);
      } else assert.equal(actual[i][key], baseline[i][key], `nav ${i}.${key}`);
    }
    const header = page.locator('.library-section-header');
    assert.equal(await header.locator('.active').getAttribute('href'), '#/dashboard/episodes');
    const routes = ['/dashboard/podcasts', '/dashboard/clips', '/dashboard/lists', '/dashboard/episodes/upload', '/dashboard/new'];
    const writes = () => page.evaluate(() => window.feedTest.calls.filter(call => /^(addFeed|refreshFeed|playEpisode|playerCommand|queueCommand|pickAudio|startDownload)$/.test(call.method)).length);
    const before = await writes();
    for (const path of routes) {
      await header.locator(`a[href="#${path}"]`).click();
      await page.waitForURL(`**/#${path}`);
      if (path === '/dashboard/episodes/upload') await page.locator('.upload-page').waitFor();
      else if (path === '/dashboard/new') await page.locator('.add-page .home-search-import').waitFor();
      // Podcasts, Clips and Lists are formal iOS routes (P7): the shared Library page, never the placeholder.
      else {
        await page.locator('.library-section-header').waitFor();
        assert.equal(await page.locator('.mobile-pilot-route').count(), 0, `${path} must not fall back to the placeholder`);
      }
      await page.goBack();
      await page.waitForURL('**/#/dashboard/episodes');
      await header.waitFor();
    }
    assert.equal(await writes(), before, 'navigation must not start native operations');
    return { nodes: actual.length, maximumDifference, routes, baseline, actual };
  } finally { await reference.close(); }
}
