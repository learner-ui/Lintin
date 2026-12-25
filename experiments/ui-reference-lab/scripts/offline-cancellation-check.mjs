import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await page.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'ios' };
      window.downloadCalls = [];
      window.Capacitor = {
        PluginHeaders: [{ name: 'LintinLibrary', methods: ['listDownloads', 'startDownload', 'cancelDownload'].map(name => ({ name, rtype: 'promise' })) }],
        nativePromise: async (_plugin, method) => {
          window.downloadCalls.push(method);
          if (method === 'listDownloads') return new Promise(resolve => { window.releaseDownloadRead = () => resolve({ revision: 0, downloadedBytes: 0, downloads: [] }); });
          return { revision: 0, downloadedBytes: 0, downloads: [] };
        },
      };
    });
    await page.goto('http://127.0.0.1:5174/tests/fixtures/offline-cancellation.html');
    await page.waitForFunction(() => window.offlineCancellationFixture);
    const native = await page.evaluate(async () => {
      const request = new AbortController();
      const pending = window.offlineCancellationFixture.nativeOffline.save({ episode: { id: 42 } }, { text: false, audio: true, languages: [] }, () => {}, request.signal).catch(error => error.name);
      while (!window.releaseDownloadRead) await new Promise(resolve => setTimeout(resolve, 0));
      request.abort(); window.releaseDownloadRead();
      return { result: await pending, calls: window.downloadCalls };
    });
    assert.equal(native.result, 'AbortError');
    assert.deepEqual(native.calls, ['listDownloads'], 'cancelled status read must cause zero native writes');
    const web = await page.evaluate(async () => {
      const original = indexedDB.open.bind(indexedDB);
      let opened = 0, release;
      // Delay only the second open (the write). Keep the real IndexedDB transaction.
      indexedDB.open = (...args) => {
        const request = original(...args), deferred = ++opened === 2;
        if (!deferred) return request;
        const proxy = { result: null, error: null, onsuccess: null, onerror: null, onblocked: null };
        request.onsuccess = () => { proxy.result = request.result; release = () => proxy.onsuccess?.(); };
        request.onerror = () => { proxy.error = request.error; proxy.onerror?.(); };
        return proxy;
      };
      const controller = new AbortController();
      const draft = { episode: { id: 42, title: 'Synthetic', podcast_title: 'Fixture' }, text: { knowledge: null, sentences: [] }, translations: [], canDownloadAudio: false };
      const pending = window.offlineCancellationFixture.browserOffline.save(draft, { text: true, audio: false, languages: [] }, () => {}, controller.signal).catch(error => error.name);
      while (!release) await new Promise(resolve => setTimeout(resolve, 0));
      controller.abort(); release();
      const result = await pending;
      indexedDB.open = original;
      const saved = await window.offlineCancellationFixture.browserOffline.read(42, new AbortController().signal);
      return { result, saved };
    });
    assert.equal(web.result, 'AbortError'); assert.equal(web.saved, null);
    console.log(engine.name(), 'passed cancellation before native download and IndexedDB write');
  } finally { await browser.close(); }
}
