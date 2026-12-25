import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    let state = { revision: 4, episodeIDs: [1,2,3], currentEpisodeID: 1 };
    let callback;
    window.queueProbe = { reject: true, requests: [] };
    window.Capacitor = {
      PluginHeaders: [{ name: 'LintinLibrary', methods: [
        ...['queueState', 'reorderQueue', 'clearQueue', 'queueCommand', 'saveQueueAsList', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
        { name: 'addListener', rtype: 'callback' },
      ] }],
      nativeCallback: (_plugin, _method, _options, listener) => { callback = listener; return '1'; },
      nativePromise: async (_plugin, method, options) => {
        if (method === 'queueState') return { queue: state };
        if (method === 'removeListener') return {};
        if (!['reorderQueue', 'clearQueue', 'queueCommand', 'saveQueueAsList'].includes(method)) throw Error('Unexpected command');
        window.queueProbe.requests.push(options);
        if (window.queueProbe.reject) throw Error('队列已变化，请刷新后重试。');
        if (method === 'saveQueueAsList') return { schemaVersion: 1, list: { id: 77, name: options.name, episodeIDs: [...state.episodeIDs] } };
        if (method === 'clearQueue') {
          state = { revision: state.revision + 1, episodeIDs: [1], currentEpisodeID: 1 };
          return { queue: state };
        }
        if (method === 'queueCommand') {
          if (options.action !== 'remove' || options.episodeID !== 1) throw Error('Unexpected removal');
          state = { revision: state.revision + 1, episodeIDs: [], currentEpisodeID: null };
          return { queue: state };
        }
        const reply = { revision: 5, episodeIDs: [1,3,2], currentEpisodeID: 1 };
        // A newer native event races the response; the late reply cannot restore removed members.
        state = { revision: 6, episodeIDs: [1,3], currentEpisodeID: 1 };
        callback(state);
        return { queue: reply };
      },
    };
  });
  await page.goto('http://127.0.0.1:5174/tests/fixtures/queue-order.html');
  const reorder = page.getByRole('button', { name: 'Reorder' });
  await reorder.click();
  await page.waitForFunction(() => document.querySelector('[data-testid=result]').textContent === 'rejected');
  assert.match(await page.getByTestId('error').textContent(), /队列已变化/);
  assert.deepEqual(JSON.parse(await page.getByTestId('state').textContent()).episodeIDs, [1,2,3]);
  await page.evaluate(() => { window.queueProbe.reject = false; });
  await reorder.click();
  await page.waitForFunction(() => document.querySelector('[data-testid=result]').textContent === 'saved');
  assert.deepEqual(JSON.parse(await page.getByTestId('state').textContent()), { revision: 6, episodeIDs: [1,3], currentEpisodeID: 1 });
  assert.equal(await page.getByTestId('error').textContent(), '');
  assert.deepEqual(await page.evaluate(() => window.queueProbe.requests), [
    { episodeIDs: [3,2], expectedRevision: 4 }, { episodeIDs: [3,2], expectedRevision: 4 },
  ]);
  await page.evaluate(() => { window.queueProbe.reject = true; });
  await page.getByRole('button', { name: 'Save list', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=result]').textContent === 'rejected');
  await page.evaluate(() => { window.queueProbe.reject = false; });
  await page.getByRole('button', { name: 'Save list', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid=result]').textContent === 'savedList:77');
  assert.deepEqual(JSON.parse(await page.getByTestId('state').textContent()), { revision: 6, episodeIDs: [1,3], currentEpisodeID: 1 });
  assert.deepEqual((await page.evaluate(() => window.queueProbe.requests)).slice(2), [
    { name: '夜间列表', expectedRevision: 6 }, { name: '夜间列表', expectedRevision: 6 },
  ]);
  for (const [button, expected, before, after] of [
    ['Clear', 'cleared', [1,3], [1]], ['Remove current', 'removed', [1], []],
  ]) {
    await page.evaluate(() => { window.queueProbe.reject = true; });
    await page.getByRole('button', { name: button, exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid=result]').textContent === 'rejected');
    assert.deepEqual(JSON.parse(await page.getByTestId('state').textContent()).episodeIDs, before);
    await page.evaluate(() => { window.queueProbe.reject = false; });
    await page.getByRole('button', { name: button, exact: true }).click();
    await page.waitForFunction(value => document.querySelector('[data-testid=result]').textContent === value, expected);
    assert.deepEqual(JSON.parse(await page.getByTestId('state').textContent()).episodeIDs, after);
  }
  assert.deepEqual((await page.evaluate(() => window.queueProbe.requests)).slice(4), [
    { expectedRevision: 6 }, { expectedRevision: 6 },
    { action: 'remove', episodeID: 1, expectedRevision: 7 }, { action: 'remove', episodeID: 1, expectedRevision: 7 },
  ]);
  assert.deepEqual(errors, []);
  console.log('PASS queue hook: reorder/clear/remove/save failures preserve state; retries use revision; newer event beats late reply');
} finally { await browser.close(); }
