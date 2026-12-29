import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { mindmapFixtureDetail } from "./mindmap-browser-fixture.mjs";
import { silentWav } from "./mobile-clips-fixture.mjs";

const web = resolve(import.meta.dirname, "../../../web");
const origin = "http://127.0.0.1:41781";
const detail = structuredClone(mindmapFixtureDetail);
const id = detail.episode.id;
detail.episode.duration_seconds = 90;
detail.state.play_position_seconds = 7.5;
detail.quality = { ...detail.quality, can_stream: true, has_audio: true, audio_source: "local" };
detail.sentences = Array.from({ length: 90 }, (_, i) => ({
  ...detail.sentences[0], id: i + 1, paragraph_id: i + 1, start_seconds: i, end_seconds: i + 1, text: "Marker " + i,
}));
// Ordering comes from the transcript, not the numeric range of sentence IDs.
detail.sentences[41].id = 942;

// Count inside the real render functions and memo factory, never in the shipped bundle.
// The positive checks before each measurement also catch a probe that stopped matching.
const probes = {
  "workspace.tsx": ['const guest = usePublicBrowsing();', 'window.count("workspace");'],
  "use-episode-workspace-projection.ts": ['const { episode, insights, state, quality } = detail;', 'window.count("projection");'],
  "offline-episode-screen.tsx": ['const { text } = useLanguage();', 'window.count("offline");'],
  "episode-workspace-header-surface.tsx": ['const { episode } = detail;', 'window.count("header");'],
  "transcript-reader.tsx": ['const { text } = useLanguage();', 'window.count("reader"); window.position = activeTime;'],
};
const routerStub = `
  const search = new URLSearchParams(location.search);
  const router = { push: href => window.pushed = href, replace: href => window.replaced = href, prefetch() {} };
  export const useRouter = () => router;
  export const usePathname = () => location.pathname;
  export const useSearchParams = () => search;
  export const useParams = () => ({ id: String(window.fixture.detail.episode.id) });
  export default function Link({children, href}) { return <a href={href}>{children}</a> }
`;

async function bundle() {
  const { outputFiles } = await build({
    entryPoints: [resolve(import.meta.dirname, "player-clock-fixture.jsx")],
    bundle: true, write: false, outfile: "clock.js", jsx: "automatic", nodePaths: [resolve(web, "node_modules")],
    loader: { ".css": "empty", ".module.css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_PNLAB_HOSTED": '"1"', "process.env": "{}" },
    plugins: [{ name: "clock-probes", setup(builder) {
      builder.onResolve({ filter: /^next\/(link|navigation|image)$/ }, () => ({ path: "router", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: routerStub, loader: "jsx", resolveDir: web }));
      builder.onLoad({ filter: /\.tsx?$/ }, async ({ path }) => {
        const probe = probes[basename(path)];
        if (!probe) return;
        const [anchor, counter] = probe;
        const source = await readFile(path, "utf8");
        assert.ok(source.includes(anchor), "Missing render probe in " + path);
        return { contents: source.replace(anchor, counter + "\n" + anchor), loader: path.endsWith(".tsx") ? "tsx" : "ts" };
      });
    } }],
  });
  return outputFiles.find(file => file.path.endsWith(".js")).contents;
}

let script, browser;
before(async () => {
  script = await bundle();
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); });

async function openEpisode(t, { guest, offline, split, bilingual }) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const user = guest ? null : { id: 1, created_at: "test", role: "member" };
  const errors = [];
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(fixture => {
    window.fixture = fixture;
    if (fixture.bilingual) {
      localStorage.setItem("pnlab-episode-translation:" + fixture.detail.episode.id,
        JSON.stringify({ languageCode: "zh-Hans", displayMode: "bilingual" }));
    }
    window.counts = {};
    window.count = key => { window.counts[key] = (window.counts[key] || 0) + 1; };
    for (const method of ["addEventListener", "removeEventListener"]) {
      const original = window[method];
      window[method] = function (type, ...args) {
        if (type === "keydown" || type === "pointerdown") window.count(method);
        return original.call(this, type, ...args);
      };
    }
  }, { detail, user, offline, bilingual });
  let state = { ...detail.state, episode_id: id, account_scope: "1:test", playback_revision: 1, is_read: 1 };
  const wav = silentWav(90);
  await page.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin || (guest && ["history", "queued"].includes(url.searchParams.get("state")))) {
      errors.push("Unexpected request " + url);
      return route.abort();
    }
    if (req.resourceType() === "document") return route.fulfill({
      contentType: "text/html", body: '<!doctype html><div id="root"></div><script src="/clock.js"></script>',
    });
    if (path === "/clock.js") return route.fulfill({ contentType: "application/javascript", body: Buffer.from(script) });
    if (path.endsWith("/audio")) return route.fulfill({
      contentType: "audio/wav", body: path.startsWith("/api/clips/") ? silentWav(2.5) : wav,
    });
    if (path.endsWith("/export/vtt")) return route.fulfill({ contentType: "text/vtt", body: "WEBVTT\n\n" });
    const json = value => route.fulfill({ json: value });
    if (path === "/api/auth/me") return json({ user });
    if (path === "/api/episodes/" + id) return json(detail);
    if (path === "/api/public/episodes/" + id) return json({ detail, episode: { ...detail.episode, sample: true } });
    if (bilingual && path.endsWith("/translations")) {
      const language = { language_code: "zh-Hans", language_label: "简体中文" };
      const transcript = detail.sentences.map(s => ({ sentence_id: String(s.id), text: "标记 " + s.start_seconds }));
      return json([{ ...language, short_code: "简", status: "SUCCEEDED",
        output: { ...detail.ai.knowledge.output, ...language, transcript } }]);
    }
    if (path.endsWith("/samples")) return json([detail.episode]);
    if (path.endsWith("/processing")) return route.fulfill({ contentType: "application/json", body: "null" });
    if (path.endsWith("/speakers")) return json({ episode_id: id, speakers: {} });
    if (path.endsWith("/chat-history")) return json({ episode_id: id, messages: [] });
    if (path.endsWith("/state") || path.endsWith("/playback/start")) {
      const data = req.postDataJSON() ?? {};
      state = { ...state, episode_id: Number(path.split("/")[3]), playback_revision: state.playback_revision + 1,
        play_position_seconds: data.start_seconds ?? data.play_position_seconds ?? state.play_position_seconds };
      return json(state);
    }
    return json([]);
  });
  const path = offline ? "/dashboard/downloads/" + id : "/dashboard/episodes/" + id + (split ? "?layout=transcript" : "?tab=transcript");
  await page.goto(origin + path);
  const play = page.locator(".episode-primary-actions .play-button").first();
  await play.click();
  await page.waitForFunction(() => {
    const audio = document.querySelector("audio");
    return window.player.playing && !audio.paused && audio.readyState >= 2 && Number.isFinite(audio.duration) && audio.currentTime > 0;
  });
  await play.click();
  await page.waitForFunction(() => !window.player.playing && document.querySelector("audio").paused);
  assert.equal(await page.evaluate(() => window.mode), guest ? "guest" : "member");
  return page;
}

async function measure(page) {
  return page.evaluate(async () => {
    const flush = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await flush();
    const mounted = window.counts;
    window.counts = {};
    const samples = [];
    // Independent commits without relying on a particular browser's timeupdate frequency.
    for (let tick = 0; tick < 20; ++tick) {
      window.player.reportMediaTime(38 + tick / 4);
      await flush();
      samples.push({
        time: window.position,
        progress: document.querySelector(".episode-playback-progress")?.value,
        highlighted: document.querySelector("[data-transcript-id].active")?.dataset.transcriptId,
      });
    }
    return { mounted, samples, counts: window.counts, position: window.position,
      progress: document.querySelector(".episode-playback-progress")?.value };
  });
}

for (const [name, options] of [
  ["member", {}], ["guest", { guest: true }], ["split transcript", { split: true }], ["offline", { offline: true }],
]) {
  test(name + " keeps the workspace and player controls idle during playback ticks", async t => {
    const page = await openEpisode(t, options);
    if (options.split) await page.locator(".episode-layout.is-split").waitFor();
    const { mounted, counts, samples } = await measure(page);
    t.diagnostic(JSON.stringify(counts));
    for (const key of ["control", "reader", "header", "addEventListener",
      ...(options.offline ? ["offline"] : ["workspace", "projection"])]) {
      assert.ok(mounted[key] > 0, key + " probe did not run");
    }
    for (const [index, sample] of samples.entries()) {
      const expected = 38 + index / 4;
      assert.equal(sample.time, expected);
      assert.equal(sample.progress, options.offline ? undefined : expected);
      assert.equal(sample.highlighted, String(detail.sentences[Math.floor(expected)].id));
    }
    assert.deepEqual(counts, { reader: 20 });
    if (options.offline) {
      await page.locator(".episode-primary-actions .play-button").click();
      await page.waitForFunction(() => {
        const audio = document.querySelector("audio");
        return !audio.paused && audio.currentTime >= 42.75 && audio.currentTime < 44;
      });
      return;
    }
    await page.evaluate(() => document.body.appendChild(document.createElement("input")).focus());
    await page.keyboard.press("Shift+c");
    assert.equal(await page.evaluate(() => window.pushed), undefined, "typing must not open clips");
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("j");
    await page.waitForFunction(() => window.position === 32.75);
    await page.keyboard.press("l");
    await page.waitForFunction(() => window.position === 42.75);
    const expected = "/dashboard/episodes/" + id + "?tab=clips&t=42";
    await page.keyboard.press("Shift+c");
    assert.equal(await page.evaluate(() => window.pushed), expected);
    if (!options.split) {
      await page.getByText("片段", { exact: true }).first().click();
      assert.equal(await page.evaluate(() => window.replaced), expected);
    }
  });
}

for (const offline of [false, true]) {
  test("playing another episode leaves the " + (offline ? "offline" : "online") + " reader at its own position", async t => {
    const page = await openEpisode(t, { offline });
    await page.evaluate(() => {
      const { player } = window;
      player.playEpisode({ ...player.current, id: player.current.id + 1 }, 18);
    });
    await page.waitForFunction(other => window.player.current.id === other && window.player.playing, id + 1);
    await page.evaluate(() => window.player.togglePlay());
    await page.waitForFunction(() => !window.player.playing && document.querySelector("audio").paused);
    const { counts, position, progress } = await measure(page);
    assert.deepEqual(counts, {});
    assert.equal(progress, undefined);
    assert.equal(position, offline ? 0 : detail.state.play_position_seconds);
    if (offline) {
      await page.locator(".episode-primary-actions .play-button").click();
      await page.waitForFunction(own => window.player.current.id === own && window.player.playing, id);
      assert.ok(await page.evaluate(() => document.querySelector("audio").currentTime < 2));
    } else {
      await page.getByText("片段", { exact: true }).first().click();
      assert.equal(await page.evaluate(() => window.replaced), "/dashboard/episodes/" + id + "?tab=clips&t=7");
    }
  });
}

test("clip review pauses the active episode and plays the clip", async t => {
  const page = await openEpisode(t, {});
  await page.locator(".episode-primary-actions .play-button").click();
  await page.waitForFunction(() => window.player.playing && !document.querySelector("audio").paused);
  await page.evaluate(() => {
    window.player.startClipReview([{ id: "a1".repeat(16), episodeId: window.player.current.id,
      title: "Clip", episodeTitle: "Episode", podcastTitle: "Podcast", durationSeconds: 2.5 }]);
  });
  await page.waitForFunction(() => {
    const [episode, clip] = document.querySelectorAll("audio");
    return episode.paused && !clip.paused && clip.readyState >= 2 && clip.duration === 2.5 && clip.currentTime > 0;
  });
});

for (const layer of ["source", "translation"]) {
  test(layer + " selection survives playback and releases the active highlight on close", async t => {
    const bilingual = layer === "translation";
    const page = await openEpisode(t, { bilingual });
    const attr = bilingual ? "data-transcript-translation-id" : "data-transcript-id";
    await page.locator(`[${attr}="41"]`).waitFor();
    await page.evaluate(attr => {
      const first = document.querySelector(`[${attr}="41"]`);
      const last = document.querySelector(`[${attr}="44"]`);
      first.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, last.childNodes.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      last.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    }, attr);
    const selected = page.locator(`[${attr}].selected`);
    await selected.first().waitFor();
    const { position } = await measure(page);
    assert.equal(position, 42.75);
    assert.deepEqual(await selected.evaluateAll((nodes, key) => nodes.map(n => n.getAttribute(key)), attr),
      ["41", "942", "43", "44"]);
    assert.equal(await page.locator(`[${attr}].active`).count(), 0);
    if (bilingual) {
      assert.equal(await page.locator("[data-transcript-id].selected").count(), 0);
      assert.equal(await page.locator('[data-transcript-id="43"].active').count(), 1);
    }
    await page.locator(".sentence-actions-close").click();
    await page.locator(`[${attr}="43"].active`).waitFor();
    assert.equal(await selected.count(), 0);
  });
}
