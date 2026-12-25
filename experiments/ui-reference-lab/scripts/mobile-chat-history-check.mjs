import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-chat-history/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const mode of ['web', 'native']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto('http://127.0.0.1:5174/tests/fixtures/chat-history.html?mode=' + mode);
    await page.waitForFunction(() => window.chatHistoryFixture?.history?.ready);
    assert.deepEqual(await page.evaluate(() => window.chatHistoryFixture.calls), ['read']);
    await page.evaluate(async () => {
      const f = window.chatHistoryFixture;
      f.history.setMessages([{ id: 'u1', role: 'user', content: '问题' }]);
      await f.history.flush();
    });
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.chatHistoryFixture.revision), 1);
    await page.evaluate(() => {
      const f = window.chatHistoryFixture;
      f.history.setMessages(current => [...current, { id: 'a1', role: 'assistant', content: '未完成', incomplete: true,
        result: { question: '问题', answer: '未完成', mode: 'streaming', citations: [] } }]);
    });
    await page.waitForFunction(() => window.chatHistoryFixture.revision === 2);
    assert.equal(await page.evaluate(() => window.chatHistoryFixture.messages[1].incomplete), true);
    // Clear cancels the queued debounce. A later timer must not resurrect the answer.
    await page.evaluate(async () => {
      const f = window.chatHistoryFixture;
      f.history.setMessages(current => [...current]);
      await f.history.clearHistory();
    });
    await page.waitForTimeout(350);
    assert.deepEqual(await page.evaluate(() => window.chatHistoryFixture.messages), []);
    assert.equal(await page.evaluate(() => window.chatHistoryFixture.revision), 3);
    await page.evaluate(() => window.chatHistoryFixture.remount());
    await page.waitForFunction(() => window.chatHistoryFixture.calls.filter(x => x === 'read').length === 2 && window.chatHistoryFixture.history.ready);
    assert.deepEqual(await page.evaluate(() => window.chatHistoryFixture.history.messages), []);
    await page.evaluate(async () => {
      const f = window.chatHistoryFixture; f.fail = true;
      f.history.setMessages([{ id: 'u2', role: 'user', content: '失败问题' }]);
      try { await f.history.flush(); } catch { /* The hook must retain the visible error. */ }
    });
    await page.waitForFunction(() => Boolean(window.chatHistoryFixture.history.historyError));
    const count = await page.evaluate(() => window.chatHistoryFixture.calls.length);
    await page.evaluate(async () => {
      const f = window.chatHistoryFixture; f.fail = false;
      try { await f.history.flush(); } catch { /* A blocked chain must not retry silently. */ }
    });
    assert.equal(await page.evaluate(() => window.chatHistoryFixture.calls.length), count);
    await page.evaluate(() => window.chatHistoryFixture.remount());
    await page.waitForFunction(() => window.chatHistoryFixture.calls.filter(x => x === 'read').length === 3 && !window.chatHistoryFixture.history.historyError);
    // An external clear bumps revision; this instance cannot overwrite it.
    await page.evaluate(async () => {
      const f = window.chatHistoryFixture; f.revision++; f.messages = [];
      f.history.setMessages([{ id: 'u3', role: 'user', content: '迟到问题' }]);
      try { await f.history.flush(); } catch { /* expected conflict */ }
    });
    await page.waitForFunction(() => window.chatHistoryFixture.history.historyError.includes('stale'));
    assert.deepEqual(await page.evaluate(() => window.chatHistoryFixture.messages), []);
    assert.deepEqual(errors, []);
    results.push({ mode, checks: ['read-only hydration', 'flush/debounce', 'partial answer', 'clear/timer', 'remount', 'failed save blocks', 'stale revision'], status: 'passed' });
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL('report.json', folder), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify({ artifact: folder.pathname, results }));
