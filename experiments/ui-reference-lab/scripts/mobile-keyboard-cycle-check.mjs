import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { discoveryNativeFixture } from './mobile-discovery-fixture.mjs';
import { contextOptions, widths, MOBILE } from './mobile-parity-helpers.mjs';

// Isolated local fixtures: native will/did edges + the delayed WKWebView resize.
// No phone or system-animation claim is made by these browser checks.
const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/${process.env.UI_RUN || '2026-09-30-round9-keyboard'}-${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const results = [];
async function keyboard(page) {
  // Native resize changes WKWebView's env bottom from 34 to 0. Earlier tests
  // pinned --app-safe-bottom itself and masked the resulting 17px Ask shift.
  await page.addStyleTag({ content: ':root { --app-safe-bottom: var(--keyboard-test-system-safe-bottom); }' });
  await page.addStyleTag({ content: readFileSync(new URL('../../../apps/mobile/src/navigation/native-viewport.css', import.meta.url), 'utf8') });
  await page.evaluate(async () => {
    const { bindNativeKeyboardChrome } = await import('/src/navigation/native-keyboard-chrome.ts');
    const listeners = new Map();
    window.keyboardTest = (name, height = 300) => listeners.get(name)?.({ keyboardHeight: height });
    bindNativeKeyboardChrome(document.documentElement, { addListener: async (name, listener) => {
      listeners.set(name, listener); return { remove() { listeners.delete(name); } };
    } }, window);
    document.documentElement.style.setProperty('--native-safe-top', '62px');
    document.documentElement.style.setProperty('--native-safe-bottom', '34px');
    document.documentElement.style.setProperty('--keyboard-test-system-safe-bottom', '34px');
  });
}
async function edge(page, name) {
  await page.evaluate(name => {
    window.keyboardTest(name);
    if (name === 'keyboardWillShow' || name === 'keyboardDidHide') {
      document.documentElement.style.setProperty('--keyboard-test-system-safe-bottom', name === 'keyboardWillShow' ? '0px' : '34px');
    }
    // Start the transition in this rendering update before measuring its clock.
    document.querySelector('.episode-chat-panel')?.getBoundingClientRect();
  }, name);
}
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await discoveryNativeFixture(page);
    await page.addInitScript(() => {
      window.Capacitor.PluginHeaders.push({ name: 'Keyboard', methods: [
        {name:'setAccessoryBarVisible',rtype:'promise'}, {name:'addListener',rtype:'callback'}, {name:'removeListener',rtype:'promise'}] });
      const original = window.Capacitor.nativePromise;
      window.Capacitor.nativePromise = (p,m,o) => p === 'Keyboard' ? Promise.resolve({}) : original(p,m,o);
    });
    await page.goto(`${MOBILE}/#/dashboard/new`);
    const search = page.locator('.add-content-input-row input'); await search.waitFor();
    await keyboard(page); await page.waitForTimeout(300);
    const height = page.viewportSize().height;
    const before = await search.boundingBox();
    const nav = page.locator('.mobile-nav');
    const navBefore = await nav.boundingBox();
    const assertCoveredChrome = async () => {
      if (width >= 1024) return;
      const box = await nav.boundingBox();
      assert.ok(Math.abs(box.y - navBefore.y) < 1 && Math.abs(box.height - navBefore.height) < 1, 'keyboard covers navigation at its unchanged screen position');
      assert.deepEqual(await nav.evaluate(e => ({ visibility: getComputedStyle(e).visibility, opacity: getComputedStyle(e).opacity })),
        { visibility: 'visible', opacity: '1' }, 'navigation must not hide or fade with keyboard events');
    };
    for (let cycle = 0; cycle < 3; cycle++) {
      await search.focus(); await edge(page, 'keyboardWillShow');
      await assertCoveredChrome();
      await page.setViewportSize({ width, height: height - 300 });
      await page.waitForTimeout(300);
      await assertCoveredChrome();
      assert.ok(Math.abs((await search.boundingBox()).y - before.y) < 1, 'search show must not recenter');
      await edge(page, 'keyboardWillHide');
      // Native hide notification precedes frame restoration: this was the missing negative case.
      assert.ok(Math.abs((await search.boundingBox()).y - before.y) < 1, 'search must not jump during dismissal');
      await page.setViewportSize({ width, height }); await edge(page, 'keyboardDidHide');
      assert.ok(Math.abs((await search.boundingBox()).y - before.y) < 1);
      await assertCoveredChrome();
    }
    results.push({ width, surface: 'search', cycles: 3 });
    await page.goto(`${MOBILE}/#/dashboard/import`);
    const importInput = page.getByRole('textbox', { name: '导入 URL', exact: true });
    await importInput.waitFor(); await keyboard(page); await page.waitForTimeout(300);
    const importBefore = await importInput.boundingBox();
    for (let cycle = 0; cycle < 3; cycle++) {
      await importInput.focus(); await edge(page, 'keyboardWillShow');
      await page.setViewportSize({ width, height: height - 300 });
      await page.waitForTimeout(300);
      assert.ok(Math.abs((await importInput.boundingBox()).y - importBefore.y) < 1, 'import URL must keep its position');
      await edge(page, 'keyboardWillHide');
      assert.ok(Math.abs((await importInput.boundingBox()).y - importBefore.y) < 1);
      await page.setViewportSize({ width, height }); await edge(page, 'keyboardDidHide');
      assert.ok(Math.abs((await importInput.boundingBox()).y - importBefore.y) < 1);
    }
    results.push({ width, surface: 'import', cycles: 3 });
    await page.goto(`${MOBILE}/tests/fixtures/library-ask.html#/dashboard/ask`);
    const ask = page.getByRole('textbox', { name: '提出一个问题' });
    await ask.waitFor(); await keyboard(page); await page.waitForTimeout(350);
    const askBefore = await ask.boundingBox();
    for (let cycle = 0; cycle < 3; cycle++) {
      await ask.focus(); await edge(page, 'keyboardWillShow');
      await page.setViewportSize({ width, height: height - 300 });
      await page.waitForTimeout(300);
      assert.ok(Math.abs((await ask.boundingBox()).y - askBefore.y) < 1, 'Ask must not recenter on keyboard show');
      await edge(page, 'keyboardWillHide');
      assert.ok(Math.abs((await ask.boundingBox()).y - askBefore.y) < 1, 'Ask must not jump before the frame is restored');
      await page.setViewportSize({ width, height }); await edge(page, 'keyboardDidHide');
      await page.waitForTimeout(300);
      assert.ok(Math.abs((await ask.boundingBox()).y - askBefore.y) < 1, 'Ask must restore without a second layout shift');
    }
    results.push({ width, surface: 'ask', cycles: 3 });
    await page.goto(`${MOBILE}/tests/fixtures/episode-chat.html?mode=native`);
    await keyboard(page);
    await page.locator('.episode-layout').evaluate(e => { e.style.minHeight = '2000px'; window.scrollTo({ top: 200, behavior: 'instant' }); });
    assert.equal(await page.evaluate(() => window.scrollY), 200);
    await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
    if (width < 1024) {
      await page.waitForTimeout(300);
      const empty = await page.locator('.episode-chat-panel').boundingBox();
      await edge(page, 'keyboardWillShow'); await page.waitForTimeout(300);
      const focused = await page.locator('.episode-chat-panel').boundingBox();
      assert.ok(Math.abs(empty.y - focused.y) < 1 && focused.height <= empty.height + 1
        && empty.height - focused.height <= 35,
        `a short welcome panel keeps its top anchor and only releases its 34px safe padding: ${JSON.stringify({ empty, focused })}`);
      await edge(page, 'keyboardWillHide'); await page.waitForTimeout(300); await edge(page, 'keyboardDidHide');
    }
    await page.getByRole('textbox', { name: '输入你的问题', exact: true }).fill('fixture');
    await page.getByRole('button', { name: '发送问题', exact: true }).click();
    await page.waitForFunction(() => window.episodeChatFixture.finish);
    await page.evaluate(() => window.episodeChatFixture.finish());
    await page.locator('.episode-chat-message.is-assistant').waitFor();
    // Long saved answers exercise the capped panel, unlike the short welcome state.
    await page.locator('.episode-chat-answer-copy').evaluate(e => { e.textContent = '回归测试正文。'.repeat(600); });
    await page.waitForTimeout(350);
    const footer = page.locator('.episode-chat-footer');
    if (width < 1024) {
      assert.equal(await footer.evaluate(e => getComputedStyle(e).paddingBottom), '42px');
      for (let cycle = 0; cycle < 3; cycle++) {
        const start = (await footer.boundingBox()).y;
        await page.evaluate(() => {
          window.chatMotionFrames = [];
          const end = performance.now() + 350;
          const sample = () => {
            const p = document.querySelector('.episode-chat-panel').getBoundingClientRect();
            const f = document.querySelector('.episode-chat-footer').getBoundingClientRect();
            window.chatMotionFrames.push({ top: p.top, bottom: p.bottom, footerBottom: f.bottom, footerTop: f.top });
            if (performance.now() < end) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        });
        await edge(page, 'keyboardWillShow');
        await page.waitForTimeout(100);
        const middle = (await footer.boundingBox()).y;
        if (middle >= start - 1) console.log(await page.locator('.episode-chat-panel').evaluate(e => ({
          visible: document.visibilityState, animations: e.getAnimations().map(a => ({ time: a.currentTime, state: a.playState,
            frames: a.effect.getKeyframes() })), inline: e.getAttribute('style'), root: document.documentElement.getAttribute('style')
        })));
        assert.ok(middle < start - 1, JSON.stringify({width,cycle,start,middle,targetHeight:await page.evaluate(()=>document.documentElement.style.getPropertyValue('--native-visible-height')),panel:await page.locator('.episode-chat-panel').evaluate(e=>({rect:e.getBoundingClientRect().toJSON(),width:innerWidth,styles:[getComputedStyle(e).getPropertyValue('--chat-available-height'),getComputedStyle(e).getPropertyValue('--native-visible-height'),getComputedStyle(e).maxHeight,getComputedStyle(e).transition],sheets:[...document.styleSheets].map(x=>x.href)}))}));
        await page.waitForTimeout(200);
        const target = (await footer.boundingBox()).y;
        await page.setViewportSize({ width, height: height - 300 });
        await page.waitForTimeout(100);
        assert.ok(Math.abs((await footer.boundingBox()).y - target) < 1, 'resize cannot double-apply inset');
        assert.equal(await footer.evaluate(e => getComputedStyle(e).paddingBottom), '8px');
        const reservedFooter = await footer.evaluate(e => ({ height: e.getBoundingClientRect().height,
          reserved: Number.parseFloat(getComputedStyle(e.parentElement).getPropertyValue('--chat-footer-height')) }));
        assert.ok(Math.abs(reservedFooter.height - reservedFooter.reserved) < 1, 'safe-area padding changes must update the reading reserve without waiting for viewport resize');
        const frames = await page.evaluate(() => window.chatMotionFrames);
        assert.ok(frames.length > 2, 'observe intermediate animation frames');
        for (let i = 0; i < frames.length; i++) {
          assert.ok(Math.abs(frames[i].top - 62) < 1, 'header remains at the physical safe top');
          assert.ok(Math.abs(frames[i].bottom - frames[i].footerBottom - 1) < 1, 'composer stays attached to the panel border');
          if (i) assert.ok(frames[i].footerTop <= frames[i - 1].footerTop + 1, 'show animation cannot reverse direction');
        }
        await edge(page, 'keyboardWillHide');
        await page.setViewportSize({ width, height }); await page.waitForTimeout(300); await edge(page, 'keyboardDidHide');
        assert.ok(Math.abs((await footer.boundingBox()).y - start) < 1, 'dismissal restores composer');
      }
      const input = page.getByRole('textbox', { name: '输入你的问题', exact: true });
      await input.fill('第一行\n第二行\n第三行\n第四行'); await page.waitForTimeout(100);
      assert.ok((await input.boundingBox()).height > 40, 'multiline composer grows');
      const measured = await footer.evaluate(e => ({ height: e.getBoundingClientRect().height,
        reserved: Number.parseFloat(getComputedStyle(e.parentElement).getPropertyValue('--chat-footer-height')) }));
      assert.ok(Math.abs(measured.height - measured.reserved) < 1, 'reading area reserves the full multiline footer');
      await edge(page, 'keyboardWillShow'); await page.waitForTimeout(70);
      await edge(page, 'keyboardWillHide'); await page.waitForTimeout(70);
      await edge(page, 'keyboardWillShow'); await edge(page, 'keyboardDidHide'); await page.waitForTimeout(300);
      assert.equal(await footer.evaluate(e => getComputedStyle(e).paddingBottom), '8px', 'late hide must not undo refocus');
      await edge(page, 'keyboardWillHide'); await page.waitForTimeout(300); await edge(page, 'keyboardDidHide');
      await input.fill(''); await page.waitForTimeout(100);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await footer.evaluate(e => getComputedStyle(e).transitionDuration), '0s');
      await edge(page, 'keyboardWillShow'); await page.waitForTimeout(50);
      assert.equal(await footer.evaluate(e => getComputedStyle(e).paddingBottom), '8px');
      await edge(page, 'keyboardWillHide'); await edge(page, 'keyboardDidHide');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
    assert.ok(await page.locator('.episode-chat-panel').evaluate(e => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1));
    await page.screenshot({ path: new URL(`${width}-chat.png`, out).pathname });
    // Dismiss a modal opened over a scrolled document without losing the reading position.
    await page.locator('.episode-chat-header > button').click();
    await page.waitForTimeout(200);
    assert.notEqual(await page.evaluate(() => document.body.style.position), 'fixed');
    assert.equal(await page.evaluate(() => window.scrollY), 200, 'dismiss must restore the underlying reading position');
    await page.waitForTimeout(100);
    assert.deepEqual(errors, []);
    results.push({ width, surface: 'assistant', cycles: width < 1024 ? 3 : 0, safeBottom: width < 1024 });
    if (width === 390) {
      await page.goto(`${MOBILE}/tests/fixtures/episode-chat.html?mode=web&delayedKeyboard=1`);
      await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
      await page.waitForTimeout(250);
      assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA', 'native overlay mode must be ready before automatic focus');
      await page.evaluate(() => window.episodeChatFixture.keyboardReady());
      await page.waitForFunction(() => document.activeElement.tagName === 'TEXTAREA');
      await page.locator('.episode-chat-header > button').click(); await page.waitForTimeout(200);
      await page.getByRole('button', { name: '打开本集问答', exact: true }).click();
      await page.waitForTimeout(200);
      await page.locator('.episode-chat-header > button').click();
      await page.evaluate(() => window.episodeChatFixture.keyboardReady());
      await page.waitForTimeout(250);
      assert.equal(await page.locator('.episode-chat-panel').count(), 0);
      assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA', 'late preparation cannot reopen the keyboard after dismissal');
      assert.equal(await page.evaluate(() => window.episodeChatFixture.calls.filter(x => x === 'keyboard-release').length), 2);
      assert.deepEqual(errors, []);
    }
    await context.close();
  }
} finally {
  await browser.close(); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify({ engine, results }));
