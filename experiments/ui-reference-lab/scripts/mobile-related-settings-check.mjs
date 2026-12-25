import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { contextOptions, widths } from './mobile-parity-helpers.mjs';
const out = new URL('../artifacts/2026-09-29-related-settings/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage();
    await nativeFixture(page, { id: 7, title: '单集详情', description: '节目说明正文' });
    await page.addInitScript(() => {
      const original = window.Capacitor.nativePromise;
      window.Capacitor.nativePromise = async (plugin, method, options) => {
        const reply = await original(plugin, method, options);
        if (plugin === 'LintinLibrary' && method === 'getEpisode') reply.related = [8, 9, 10].map(id => ({ ...reply.episode,
          id, title: `相关节目 ${id}`, userState: { ...reply.episode.userState, episodeID: id } }));
        return reply;
      };
    });
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7');
    await page.locator('.related-episodes').waitFor();
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--app-safe-top', '62px');
      document.documentElement.style.setProperty('--app-safe-bottom', '34px');
    });
    assert.equal(await page.locator('.related-episodes a').count(), 3);
    const card = page.locator('.related-episodes a').first();
    await card.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(350);
    if (width < 1024) {
      const bounds = await page.evaluate(() => ({ card: document.querySelector('.related-episodes a').getBoundingClientRect().bottom,
        nav: document.querySelector('.mobile-nav').getBoundingClientRect().top }));
      assert.ok(bounds.card <= bounds.nav, JSON.stringify(bounds));
    }
    await page.evaluate(async () => { await window.Capacitor.nativePromise('LintinLibrary', 'playEpisode', { episodeID: 7 }); });
    await page.locator('.global-player').waitFor();
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(350);
    const playerBounds = await page.evaluate(() => ({ card: document.querySelector('.related-episodes a').getBoundingClientRect().bottom,
      player: document.querySelector('.global-player').getBoundingClientRect().top }));
    assert.ok(playerBounds.card <= playerBounds.player, JSON.stringify(playerBounds));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
    if (width === 390) await page.screenshot({ path: new URL('related-390.png', out).pathname });
    await card.click();
    await page.waitForURL('**/#/dashboard/episodes/8');
    if (width <= 768) {
      await page.goto('http://127.0.0.1:5174/#/dashboard/settings');
      await page.locator('.settings-mobile-index a').filter({ hasText: '开发者' }).click();
      await page.getByRole('tab', { name: 'ASR 转录 API', exact: true }).click();
      await page.getByRole('tab', { name: '大语言模型 API', exact: true }).click();
      await page.getByRole('tab', { name: 'ASR 转录 API', exact: true }).click();
      await page.getByRole('button', { name: '返回设置', exact: true }).click();
      await page.waitForURL('**/#/dashboard/settings');
      await page.locator('.settings-mobile-index').waitFor({ state: 'visible' });
    }
    results.push({ width, relatedOpen: true, settingsBack: width <= 768 ? true : 'desktop' });
    console.log('PASS', width);
    await context.close();
  }
} finally { await browser.close(); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2)); }
