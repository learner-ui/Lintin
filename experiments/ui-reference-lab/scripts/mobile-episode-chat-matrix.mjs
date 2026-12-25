import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-episode-chat/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const reports = [];
async function geometry(page) {
  return page.evaluate(() => {
    const selectors = ['.episode-chat-panel', '.episode-chat-header', '.episode-chat-footer', '.episode-chat-composer-shell', '.episode-ask-fab'];
    return selectors.map(selector => {
      const el = document.querySelector(selector), rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return { selector, x: rect.x, y: rect.y, width: rect.width, height: rect.height, font: style.fontSize,
        line: style.lineHeight, radius: style.borderRadius, background: style.backgroundImage, animation: style.animationDuration };
    });
  });
}
async function motion(page, selector, name) {
  const frames = await page.evaluate(({ selector, name }) => new Promise((resolve, reject) => {
    // Observe the actual React DOM commit; background rAF throttling can miss
    // the entire 150ms exit while other isolated browser suites are running.
    const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Animation observation timed out: ' + name + ' state=' + document.querySelector('.episode-chat-panel')?.dataset.state)); }, 3000);
    const observer = new MutationObserver(() => {
      try {
      const panel = document.querySelector('.episode-chat-panel');
      if (!panel || panel.dataset.state !== (name.endsWith('enter') ? 'open' : 'closed')) return;
      observer.disconnect(); clearTimeout(timeout);
      const animation = panel.getAnimations().find(item => item.animationName === name);
      if (!animation) { reject(new Error('Expected original Chat animation: ' + name)); return; }
      animation.pause();
      const frames = [30, 110].map(time => {
        animation.currentTime = time;
        const style = getComputedStyle(panel);
        return { time, opacity: style.opacity, transform: style.transform, duration: animation.effect.getTiming().duration };
      });
      animation.finish(); resolve(frames);
      } catch (error) { observer.disconnect(); clearTimeout(timeout); reject(error); }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
    document.querySelector(selector).click();
  }), { selector, name });
  assert.ok(frames.every(frame => frame.duration === 150));
  assert.notEqual(frames[0].opacity, frames[1].opacity);
  assert.notEqual(frames[0].transform, frames[1].transform);
  return frames;
}
// As on Web, sending uses the current model service directly: no second confirmation (user decision 2026-09-28).
async function sentWithoutConfirmation(page) {
  await page.waitForFunction(() => window.episodeChatFixture.calls.includes('answer'));
  assert.equal(await page.getByRole('alertdialog').count(), 0);
}
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const height = width === 320 ? 720 : width === 390 ? 844 : 900;
    const row = { width, modes: [] }; reports.push(row);
    for (const mode of ['web', 'native']) {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024, colorScheme: 'light' });
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(String(error)));
      console.log('Checking', width, mode);
      await page.goto('http://127.0.0.1:5174/tests/fixtures/episode-chat.html?mode=' + mode);
      await page.locator('.episode-ask-fab').waitFor();
      const opening = await motion(page, '.episode-ask-fab', 'episode-chat-enter');
      const input = page.getByRole('textbox', { name: '输入你的问题', exact: true });
      await input.waitFor(); await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.episodeChatFixture.calls.includes('answer')), false);
      const empty = await geometry(page);
      const viewport = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width, touch: navigator.maxTouchPoints }));
      assert.equal(viewport.client, width); assert.ok(viewport.scroll <= width + 1); assert.ok(Math.abs(viewport.visual - width) < 1);
      await input.fill('本集说什么？'); await page.getByRole('button', { name: '发送问题', exact: true }).click();
      if (mode === 'native') await sentWithoutConfirmation(page);
      await page.waitForFunction(() => document.querySelector('.episode-chat-message.is-assistant')?.textContent.includes('本集解释了'));
      assert.equal(await page.locator('.episode-chat-message.is-assistant').getAttribute('data-incomplete'), 'true');
      assert.equal(await page.getByRole('button', { name: '停止回复', exact: true }).count(), 1);
      await page.evaluate(() => window.episodeChatFixture.finish());
      await page.waitForFunction(() => window.episodeChatFixture.messages.some(m => m.role === 'assistant' && !m.incomplete));
      await page.waitForTimeout(180);
      const complete = await geometry(page);
      const closing = await motion(page, '.episode-chat-header button', 'episode-chat-exit');
      await page.locator('.episode-chat-panel').waitFor({ state: 'detached' });
      await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
      await page.waitForTimeout(180);
      await page.screenshot({ path: new URL(width + '-' + mode + '-answer.png', folder).pathname });
      await page.getByRole('button', { name: '来源 1，跳转到 0:12' }).click();
      assert.deepEqual(await page.evaluate(() => window.episodeChatFixture.locates), [12]);
      if (width < 1024) {
        await page.waitForTimeout(180); await page.getByRole('button', { name: '打开本集问答', exact: true }).click(); await page.waitForTimeout(180);
      }
      await page.getByRole('button', { name: '清空聊天记录', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '清空', exact: true }).click();
      await page.waitForFunction(() => window.episodeChatFixture.messages.length === 0);
      await page.waitForTimeout(350);
      await page.evaluate(() => window.episodeChatFixture.remount());
      await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
      await page.waitForTimeout(200); assert.equal(await page.locator('.episode-chat-message').count(), 0);
      if (mode === 'native') {
        const firstAnswers = await page.evaluate(() => window.episodeChatFixture.calls.filter(x => x === 'answer').length);
        await input.fill('第二个问题？'); await page.getByRole('button', { name: '发送问题', exact: true }).click();
        await page.waitForFunction(count => window.episodeChatFixture.calls.filter(x => x === 'answer').length > count, firstAnswers);
        await page.getByRole('button', { name: '停止回复', exact: true }).click();
        await page.waitForFunction(() => window.episodeChatFixture.calls.includes('cancel'));
        await page.evaluate(() => window.episodeChatFixture.finish()); await page.waitForTimeout(300);
        assert.equal(await page.locator('.episode-chat-message.is-assistant').getAttribute('data-incomplete'), 'true');
        // Retry re-sends once with the current service; an unmount afterwards starts nothing new.
        const before = await page.evaluate(() => window.episodeChatFixture.calls.filter(x => x === 'answer').length);
        await page.getByRole('button', { name: '重试', exact: true }).click();
        await page.waitForFunction(count => window.episodeChatFixture.calls.filter(x => x === 'answer').length === count + 1, before);
        assert.equal(await page.getByRole('alertdialog').count(), 0);
        await page.evaluate(() => window.episodeChatFixture.unmount()); await page.waitForTimeout(180);
        assert.equal(await page.evaluate(() => window.episodeChatFixture.calls.filter(x => x === 'answer').length), before + 1);
      }
      assert.deepEqual(errors, []);
      row.modes.push({ mode, viewport, empty, complete, opening, closing, checks: ['read-only open', 'incremental-before-final', 'history', 'citation', 'clear/reopen', ...(mode === 'native' ? ['current-model send without confirmation', 'stop/late', 'unmount'] : [])] });
      await context.close();
    }
    assert.deepEqual(row.modes[0].empty, row.modes[1].empty);
    assert.deepEqual(row.modes[0].complete, row.modes[1].complete);
    assert.deepEqual(row.modes[0].opening, row.modes[1].opening);
    assert.deepEqual(row.modes[0].closing, row.modes[1].closing);
    row.status = 'passed';
  }
} finally { await browser.close(); writeFileSync(new URL('report.json', folder), JSON.stringify(reports, null, 2)); }
console.log(JSON.stringify({ artifact: folder.pathname, widths: reports.map(r => ({ width: r.width, status: r.status })) }));
