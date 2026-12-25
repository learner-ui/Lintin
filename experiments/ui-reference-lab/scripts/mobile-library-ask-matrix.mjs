import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-library-ask/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
const base = 'http://127.0.0.1:5174/tests/fixtures/library-ask.html';
const question = '如何改善睡眠？';
async function geometry(page, selectors) {
  return page.evaluate(selectors => selectors.map(selector => {
    const el = document.querySelector(selector), r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return { selector, x: r.x, y: r.y, width: r.width, height: r.height, box: s.boxSizing, font: s.fontSize, line: s.lineHeight, gap: s.gap, radius: s.borderRadius };
  }), selectors);
}
// As on Web, asking uses the current model service directly: no second confirmation (user decision 2026-09-28).
async function sent(page) {
  await page.getByRole('status', { name: '正在查找来源' }).waitFor();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
}
async function motion(page, closing = false) {
  return page.evaluate(closing => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Missing source animation')); }, 3000);
    const observer = new MutationObserver(() => {
      const el = document.querySelector('.ask-source-dialog');
      if (!el || el.dataset.state !== (closing ? 'closing' : 'open')) return;
      const animation = el.getAnimations().find(a => a.animationName?.startsWith('ask-source-'));
      if (!animation) return;
      clearTimeout(timer); observer.disconnect(); animation.pause();
      const frames = [30, 110].map(time => {
        animation.currentTime = time; const s = getComputedStyle(el);
        return { time, transform: s.transform, opacity: s.opacity, duration: animation.effect.getTiming().duration, name: animation.animationName };
      });
      animation.finish(); resolve(frames);
    });
    observer.observe(document.body, { subtree: true, attributes: true, childList: true });
    document.querySelector(closing ? '.ask-source-dialog-actions button:last-child' : '.ask-answer-source-card').click();
  }), closing);
}
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const height = width === 320 ? 720 : width === 390 ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), reference = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    const row = { width }; report.push(row); console.log('Ask journey', width);
    async function compare(stage, selectors, path) {
      await reference.goto(base + '?reference=' + stage + '#' + path);
      await reference.locator(selectors[0]).waitFor(); await reference.waitForTimeout(550);
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(550);
      const native = await geometry(page, selectors), web = await geometry(reference, selectors);
      assert.deepEqual(native, web, stage + ' geometry differs at ' + width); row[stage] = native;
    }
    await page.goto(base + '#/dashboard/ask');
    await page.getByRole('textbox', { name: '提出一个问题' }).waitFor();
    await compare('welcome', ['.ask-welcome', '.ask-welcome h1', '.ask-composer', '.ask-history-link'], '/dashboard/ask');
    await page.getByRole('textbox', { name: '提出一个问题' }).fill(question);
    await page.getByRole('button', { name: '提问', exact: true }).click(); await sent(page);
    await compare('loading', ['.ask-query-stage', '.ask-query-loading', '.ask-answer-question'], '/dashboard/ask/q');
    await page.evaluate(() => window.askFixture.finish());
    await page.locator('.ask-answer-body').waitFor();
    await compare('answer', ['.ask-answer-document', '.ask-answer-question', '.ask-answer-source-card', '.ask-answer-body', '.ask-answer-footer'], '/dashboard/ask/q');
    row.enter = await motion(page); const referenceEnter = await motion(reference);
    assert.deepEqual(row.enter, referenceEnter);
    assert.notEqual(row.enter[0].transform, row.enter[1].transform);
    await page.waitForTimeout(100);
    assert.deepEqual(await geometry(page, ['.ask-source-dialog', '.ask-source-excerpt']), await geometry(reference, ['.ask-source-dialog', '.ask-source-excerpt']));
    await page.screenshot({ path: new URL(width + '-source.png', folder).pathname });
    row.exit = await motion(page, true); assert.deepEqual(row.exit, await motion(reference, true));
    await page.locator('.ask-source-dialog').waitFor({ state: 'detached' });
    await page.locator('.ask-citation-reference').click();
    await page.getByRole('button', { name: '立即播放', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.askFixture.plays), [{ episodeID: 7, seconds: 42 }]);
    await page.getByRole('button', { name: '分享', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.askFixture.shares), ['saved-1']);
    await page.locator('.ask-answer-footer').getByRole('link', { name: '历史', exact: true }).click();
    await page.locator('.ask-history-row').waitFor();
    await compare('history', ['.ask-history-page', '.ask-history-search', '.ask-history-row'], '/dashboard/ask/history');
    await page.getByRole('textbox', { name: '搜索问答历史' }).fill('不匹配');
    await page.locator('.ask-history-empty').waitFor();
    await page.getByRole('textbox', { name: '搜索问答历史' }).fill('');
    await page.locator('.ask-history-row').click(); await page.locator('.ask-answer-body').waitFor();
    assert.equal(await page.evaluate(() => window.askFixture.calls.filter(c => c === 'answer').length), 1);
    await page.locator('.ask-answer-related button').first().click(); await sent(page);
    await page.getByRole('button', { name: '停止等待' }).click();
    await page.waitForFunction(() => window.askFixture.calls.includes('cancel'));
    await page.getByRole('textbox', { name: '提出一个问题' }).waitFor();
    await page.evaluate(() => window.askFixture.navigate('/dashboard/ask/q?q=未保存问题'));
    await page.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(() => window.askFixture.calls.filter(c => c === 'answer').length), 2);
    await page.getByRole('button', { name: '重试', exact: true }).click(); await sent(page);
    await page.evaluate(() => window.askFixture.fail()); await page.getByRole('alert').waitFor();
    assert.match(await page.getByRole('alert').innerText(), /隔离供应商失败/);
    row.viewport = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width, touch: navigator.maxTouchPoints }));
    assert.equal(row.viewport.client, width); assert.ok(row.viewport.scroll <= width + 1); assert.ok(Math.abs(row.viewport.visual - width) < 1);
    assert.deepEqual(errors, []); row.passed = true; await context.close();
  }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname); await browser.close();
}
