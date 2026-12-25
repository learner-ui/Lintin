import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';

// Generated test tone for media ownership/decoding only, never podcast content or an end-to-end playback claim.
// This keeps the regression runnable from Git without uploading the user's downloaded media.
const samples = 26_400, bytes = Buffer.alloc(44 + samples * 2);
bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 440 / 8000) * 1000), 44 + i * 2);
const engines = process.env.LINTIN_UI_ENGINE === 'webkit' ? [webkit] : [chromium, webkit];
for (const engine of engines) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      const local = url.hostname === '127.0.0.1' || (url.protocol === 'blob:' && new URL(url.origin).hostname === '127.0.0.1');
      return local ? route.continue() : route.abort();
    });
    await context.route('**/fixture-audio.wav', route => route.fulfill({ body: bytes, contentType: 'audio/wav' }));
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:5174/tests/fixtures/player-source-switch.html');
    await page.getByRole('button', { name: 'Online video', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid=kind]').textContent === 'youtube');
    await page.getByRole('button', { name: 'Offline audio', exact: true }).click();
    await page.waitForFunction(() => {
      const audio = document.querySelector('audio');
      return audio.currentSrc.startsWith('blob:') && audio.readyState >= 2 && !audio.paused && audio.duration > 0;
    });
    assert.equal(await page.getByTestId('kind').textContent(), 'audio', 'same identity must switch media owner');
    await page.getByRole('button', { name: 'Toggle', exact: true }).click();
    assert.equal(await page.locator('audio').evaluate(audio => audio.paused), true);
    assert.deepEqual(await page.evaluate(() => window.mediaFixture.commands), [], 'audio controls must not dispatch YouTube commands');
    await page.getByRole('button', { name: 'Online video', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid=kind]').textContent === 'youtube');
    assert.equal(await page.locator('audio').getAttribute('src'), null);
    console.log(engine.name(), 'passed video → audio → video, real audio decode and pause');
  } finally { await browser.close(); }
}
