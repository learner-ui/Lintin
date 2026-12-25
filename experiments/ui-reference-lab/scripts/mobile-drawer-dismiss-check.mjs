import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { discoveryNativeFixture, installWebDiscoveryRoutes } from './mobile-discovery-fixture.mjs';
import { podcastDetailNativeData, podcastNativeFixture } from './mobile-podcast-detail-fixture.mjs';
import { contextOptions, MOBILE, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

const engine = process.env.LINTIN_UI_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const folder = new URL(`../artifacts/${new Date().toISOString().replaceAll(':', '-')}-drawer-dismiss-${engine}/`, import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb(), report = [];
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));

async function fixture(page, side, feature, forbidden) {
  if (feature === 'home') {
    if (side === 'web') await installWebDiscoveryRoutes(page, forbidden);
    else await discoveryNativeFixture(page);
  } else {
    const data = podcastDetailNativeData();
    if (side === 'mobile') await podcastNativeFixture(page, data);
    else await page.route('**/api/**', route => {
      const url = new URL(route.request().url());
      if (route.request().method() === 'GET' && url.pathname === '/api/episodes') {
        return route.fulfill({ json: ['inbox', 'updates'].includes(url.searchParams.get('state')) ? data.web.episodes : [] });
      }
      forbidden.push(`${route.request().method()} ${url.pathname}`);
      return route.fulfill({ status: 418, json: { detail: 'not in fixture' } });
    });
  }
  await page.addInitScript(() => {
    localStorage.setItem('shengzhi-theme', 'dark');
    localStorage.setItem('shengzhi-locale', 'zh');
    const bridge = window.Capacitor;
    if (!bridge) return;
    bridge.PluginHeaders.push({ name: 'Keyboard', methods: [
      ...['setResizeMode', 'setAccessoryBarVisible', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
      { name: 'addListener', rtype: 'callback' },
    ] });
    const original = bridge.nativePromise;
    bridge.nativePromise = (plugin, method, options) => plugin === 'Keyboard' ? Promise.resolve({}) : original(plugin, method, options);
  });
}

async function styles(page, layerSelector, dialogSelector) {
  return page.evaluate(({ layerSelector, dialogSelector }) => {
    const layer = document.querySelector(layerSelector), dialog = document.querySelector(dialogSelector);
    const backdrop = getComputedStyle(layer, layer.classList.contains('is-drawer-layer') ? '::before' : null);
    const rgba = color => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const active = dialog.querySelector('[data-drawer-item].is-active');
    const rect = dialog.getBoundingClientRect();
    return { background: rgba(backdrop.backgroundColor), blur: backdrop.backdropFilter,
      active: active ? { background: getComputedStyle(active).backgroundColor, color: getComputedStyle(active).color,
        border: getComputedStyle(active).borderTopColor } : null,
      x: rect.x, width: rect.width, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  }, { layerSelector, dialogSelector });
}

try {
  await server.ready();
  for (const width of widths) for (const side of ['web', 'mobile']) for (const feature of ['home', 'library']) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [], forbidden = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(String(error)));
    await fixture(page, side, feature, forbidden);
    const url = `${side === 'web' ? WEB : MOBILE + '/#'}/dashboard/${feature === 'home' ? 'home' : 'episodes'}`;
    await page.goto(url);
    await page.evaluate(() => {
      window.drawerEvents = [];
      for (const type of ['pointerdown', 'pointerup', 'click', 'focusin', 'focusout']) document.addEventListener(type, event => {
        if (type === 'click' && event.target.closest?.('.podwise-home-customize-trigger')) window.drawerOpenerFocus = document.activeElement;
        window.drawerEvents.push({ type, time: performance.now(), target: event.target.className,
          active: document.activeElement?.className, detail: event.detail });
      }, true);
    });
    const layerSelector = feature === 'home' ? '.podwise-home-customize-layer' : '.library-episode-help-layer';
    const dialogSelector = feature === 'home' ? '.podwise-home-customize-drawer' : '.library-episode-help-dialog';
    const layer = page.locator(layerSelector), dialog = page.locator(dialogSelector);
    const trigger = page.locator(feature === 'home' ? '.podwise-home-customize-trigger' : '.library-status-overflow-mobile:visible, .library-status-help-desktop:visible').first();
    if (feature === 'library') await page.locator('.library-episode-row').first().waitFor();
    // WebKit pointer activation blurs buttons; preserve the actual pre-dialog focus.
    const open = async () => {
      await trigger.scrollIntoViewIfNeeded(); await page.waitForTimeout(250);
      await trigger.click();
      try { await dialog.waitFor(); } catch (error) {
        await page.screenshot({ path: new URL(`${side}-${feature}-${width}-open-failure.png`, folder).pathname });
        writeFileSync(new URL(`${side}-${feature}-${width}-open.json`, folder), JSON.stringify(await page.evaluate(() => window.drawerEvents), null, 2));
        throw error;
      }
      await page.waitForTimeout(550);
    };
    await open();
    const isDrawer = feature === 'home' || await dialog.evaluate(e => e.classList.contains('is-drawer'));
    const point = { x: 20, y: 210 };
    if (feature === 'library' && isDrawer) {
      const row = await page.locator('.library-episode-hit-area').first().boundingBox();
      point.x = Math.min(row.x + 20, (await dialog.boundingBox()).x - 10);
      point.y = row.y + row.height / 2;
    }
    const measurements = [];
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.waitForTimeout(250);
      const measured = await styles(page, layerSelector, dialogSelector);
      const expected = theme === 'dark' ? [18, 16, 25, 204] : [251, 250, 247, 204];
      assert.ok(measured.background.every((channel, i) => Math.abs(channel - expected[i]) <= 1), `${side}/${feature}/${width}/${theme} backdrop ${measured.background}`);
      assert.equal(measured.blur, 'blur(4px)', `${side}/${feature}/${width}/${theme} blur ${JSON.stringify(measured)}`);
      assert.equal(measured.overflow, false);
      if (measured.active) assert.deepEqual(measured.active, theme === 'dark'
        ? { background: 'rgb(36, 28, 62)', color: 'rgb(251, 250, 247)', border: 'rgb(169, 149, 255)' }
        : { background: 'rgb(240, 236, 255)', color: 'rgb(23, 20, 29)', border: 'rgb(114, 87, 232)' });
      if (isDrawer) assert.ok(Math.abs(measured.width - Math.min(width * .8, 384)) < 1);
      measurements.push({ theme, ...measured });
      if (width === 390) await page.screenshot({ path: new URL(`${side}-${feature}-${theme}.png`, folder).pathname });
    }
    // Starting inside and releasing outside is a drag, not an outside click.
    const heading = await dialog.locator('h2').boundingBox();
    await page.mouse.move(heading.x + 10, heading.y + 10); await page.mouse.down();
    await page.mouse.move(point.x, point.y); await page.mouse.up();
    assert.equal(await dialog.isVisible(), true);
    // A cancelled pointer cannot close the layer or leave a stale outside-click origin.
    await layer.dispatchEvent('pointerdown', { pointerId: 21, pointerType: 'touch', isPrimary: true, button: 0 });
    await layer.dispatchEvent('pointercancel', { pointerId: 21, pointerType: 'touch', isPrimary: true });
    assert.equal(await dialog.isVisible(), true);
    // Holding for longer than the exit duration must not expose an underlying episode.
    await page.mouse.move(point.x, point.y); await page.mouse.down();
    await page.waitForTimeout(420);
    assert.equal(await dialog.getAttribute('aria-hidden'), 'false');
    await page.mouse.up();
    await page.waitForTimeout(30);
    assert.equal(await layer.evaluate(e => getComputedStyle(e).pointerEvents), 'auto');
    assert.equal(await page.evaluate(({ x, y, selector }) => document.elementFromPoint(x, y)?.closest(selector) !== null, { ...point, selector: layerSelector }), true);
    // A second tap during exit is still consumed by the retiring backdrop.
    if (width < 1024) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
    await layer.waitFor({ state: 'detached' });
    assert.equal(page.url(), url, 'closing must not navigate to the row beneath');
    if (width < 1024) {
      await open();
      await page.touchscreen.tap(point.x, point.y);
      await layer.waitFor({ state: 'detached' });
      assert.equal(page.url(), url, 'touch close must stay on the current page');
    }
    await open();
    if (feature === 'home') {
      const toggle = dialog.locator('.podwise-home-visibility-toggle').first();
      const initial = await toggle.getAttribute('aria-pressed'); await toggle.click();
      await page.mouse.click(point.x, point.y); await layer.waitFor({ state: 'detached' });
      await open(); assert.equal(await toggle.getAttribute('aria-pressed'), initial, 'outside close cancels the draft');
    } else if (isDrawer) {
      await dialog.getByRole('button', { name: '帮助', exact: true }).click();
      await page.locator('.library-episode-help-layer:not(.is-drawer-layer)').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.library-episode-help-layer:not(.is-drawer-layer)').waitFor({ state: 'detached' });
      assert.equal(await dialog.isVisible(), true, 'nested Help closes independently');
    }
    await page.keyboard.press('Escape'); await layer.waitFor({ state: 'detached' });
    // Check a single dismissal: a deliberate second pointer gesture may legitimately blur restored focus.
    const focusRestored = await trigger.evaluate((e, feature) => document.activeElement === (feature === 'home' ? window.drawerOpenerFocus : e), feature);
    if (!focusRestored) {
      writeFileSync(new URL(`${side}-${feature}-${width}-focus.json`, folder), JSON.stringify(await page.evaluate(() => window.drawerEvents), null, 2));
    }
    assert.equal(focusRestored, true, `${side}/${feature}/${width} restores pre-dialog focus`);
    await page.emulateMedia({ reducedMotion: 'reduce' }); await open();
    if (width < 1024) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
    await layer.waitFor({ state: 'detached' }); assert.equal(page.url(), url);
    await page.waitForTimeout(3000); assert.deepEqual(errors, []); assert.deepEqual(forbidden, []);
    if (side === 'mobile') assert.deepEqual(await page.evaluate(() => (window.discoveryTest ?? window.podcastTest).calls.filter(c => /^(playEpisode|playerCommand|queueCommand|setEpisodeState|startDownload)$/.test(c.method))), []);
    // After the layer is gone, a new intentional row click must still navigate.
    if (feature === 'library' && isDrawer) {
      await page.mouse.click(point.x, point.y);
      await page.waitForURL(/dashboard\/episodes\/\d+/);
    }
    report.push({ width, side, feature, isDrawer, measurements, passed: true });
    console.log('PASS', width, side, feature);
    await context.close();
  }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname); await browser.close(); server.stop();
}
