import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { createEpisodeRouteCssAudit, createEpisodeRouteCssFixture, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';
import { compare, contextOptions, layerAnimations, MOBILE, settle, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs the .next-preview build over fixture routes; iOS runs the formal workspace over a
// fake Native transport with the same episode, AI content, transcript and translation. No device, network or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-episode-translation/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb();
const fixture = createEpisodeRouteCssFixture();
const id = fixture.ids.processed, title = '翻译对照节目';
Object.assign(fixture.processed, { title });
Object.assign(fixture.processed.episode, { title });
// The device fixture resumes at 42 s; Web's fallback clock reads the saved position, so both mark the same sentence.
fixture.processed.state.play_position_seconds = 42;
const knowledge = fixture.processed.ai.knowledge.output, sentences = fixture.processed.sentences;
// The shared fixture carries no keywords, highlights or Q&A; add sourced items so every translated section is compared.
Object.assign(knowledge, {
  keywords: [
    { keyword: '阶段进度', explanation: '长任务按阶段、批次和恢复边界持续显示。', source_quote: sentences[0].text, start_seconds: sentences[0].start_seconds },
    { keyword: '分阶段交付', explanation: '摘要和逐字稿先后可用。', source_quote: sentences[2].text, start_seconds: sentences[2].start_seconds },
  ],
  highlights: [
    { text: sentences[1].text, reason: '说明等待期间的反馈需求。', source_quote: sentences[1].text, start_seconds: sentences[1].start_seconds },
    { text: sentences[2].text, reason: '指出交付顺序。', source_quote: sentences[2].text, start_seconds: sentences[2].start_seconds },
  ],
  qa: [{ question: '长音频处理的核心痛点是什么？', answer: '不能把各阶段压成一次不可观察的长任务。', source_quote: sentences[0].text, start_seconds: sentences[0].start_seconds }],
});
const translatedText = value => value ? `Translated｜${value}` : '';
const translatedNode = node => typeof node === 'string' ? translatedText(node)
  : { ...node, name: translatedText(node?.name || ''), children: (node?.children || []).map(translatedNode) };

/** One translation per side: Web keys sentences by detail ID, the device by generation-local segment index. */
function translation(code, label, sentenceID) {
  return { language_code: code, language_label: label, summary: translatedText(knowledge.summary),
    takeaways: (knowledge.takeaways || []).map(translatedText),
    outline: (knowledge.outline || []).map(item => ({ title: translatedText(item.title), preview: translatedText(item.preview || '') })),
    mindmap: translatedNode(knowledge.mindmap),
    keywords: (knowledge.keywords || []).map(item => ({ keyword: translatedText(item.keyword), explanation: translatedText(item.explanation || '') })),
    highlights: (knowledge.highlights || []).map(item => ({ text: translatedText(item.text), reason: translatedText(item.reason || '') })),
    qa: (knowledge.qa || []).map(item => ({ question: translatedText(item.question), answer: translatedText(item.answer) })),
    transcript: sentences.map((sentence, index) => ({ sentence_id: String(sentenceID(sentence, index)), text: translatedText(sentence.text) })) };
}
const LANGUAGES = [['en', 'English', 'EN'], ['zh-Hans', '简体中文', '简'], ['zh-Hant', '繁體中文', '繁'], ['ja', '日本語', 'JP'], ['ko', '한국어', 'KO']];
const FAILED = '整集翻译未完成，请检查模型设置后重试。';
function runs(sentenceID) {
  return LANGUAGES.map(([code, label, short]) => ({ language_code: code, language_label: label, short_code: short, status: 'MISSING',
    ...(code === 'en' ? { status: 'SUCCEEDED', run_id: 'run-en', provider: 'fixture', model: 'fixture-model', prompt_version: 'fixture',
      created_at: '2026-09-28T00:00:00.000Z', latency_ms: 1200, error_message: null, output: translation(code, label, sentenceID) } : {}),
    ...(code === 'ja' ? { status: 'FAILED', run_id: 'run-ja', error_message: FAILED } : {}) }));
}
const webRuns = runs(sentence => sentence.id), nativeRuns = runs((_, index) => index);

async function translatedNativeEpisode(page) {
  await nativeFixture(page, { id, title });
  await page.addInitScript(({ id, output, sources, runs, languages }) => {
    const bridge = window.Capacitor, original = bridge.nativePromise, test = window.episodeTest;
    // The real iOS app has the Keyboard plugin; this isolated translation fixture does not animate a keyboard.
    bridge.PluginHeaders.push({ name: 'Keyboard', methods: [
      ...['setResizeMode', 'setAccessoryBarVisible', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
      { name: 'addListener', rtype: 'callback' },
    ] });
    const taskID = '00000000-0000-4000-8000-000000000042';
    const state = { episodeID: id, generation: 1, bundleID: 'fixture-bundle', sourceAvailable: true, sourceKind: 'canonical_asr', status: 'COMPLETED' };
    // The device keeps its audited runs across a WebView reload; the fake keeps them for the session.
    const saved = sessionStorage.getItem('translation-fixture-runs');
    const persist = () => sessionStorage.setItem('translation-fixture-runs', JSON.stringify(test.runs));
    Object.assign(test, { runs: saved ? JSON.parse(saved) : runs, translateDelay: 400, translateFail: false,
      models: [{ capabilityID: 'cap-1', providerID: 'fixture', model: 'fixture-model', providerName: 'Fixture', destination: 'api.example.test' }] });
    bridge.PluginHeaders.find(p => p.name === 'LintinKnowledge').methods = ['episodeState', 'models', 'content', 'translations', 'translate']
      .map(name => ({ name, rtype: 'promise' }));
    bridge.PluginHeaders.find(p => p.name === 'LintinASR').methods.push({ name: 'segments', rtype: 'promise' });
    const reply = value => ({ valueJSON: JSON.stringify(value) });
    bridge.nativePromise = async (plugin, method, options) => {
      if (plugin === 'Keyboard') return {};
      if (plugin === 'LintinLibrary' && method === 'getEpisode') {
        const result = await original(plugin, method, options);
        result.related = [{...result.episode,id:id+1,userState:undefined,title:'下一集相关推荐',positionSeconds:0}];
        return result;
      }
      if (plugin === 'LintinKnowledge' && ['models', 'translations', 'translate'].includes(method)) test.calls.push({ plugin, method, options });
      if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: structuredClone(state) };
      if (plugin === 'LintinKnowledge' && method === 'models') return { models: structuredClone(test.models) };
      if (plugin === 'LintinKnowledge' && method === 'content') return { content: { episodeID: id, bundleID: 'fixture-bundle', providerID: 'fixture',
        model: 'fixture', promptVersion: 'fixture', inputSHA256: 'fixture', publishedAt: 1790467200, sourceAvailable: true, json: JSON.stringify(output) } };
      if (plugin === 'LintinKnowledge' && method === 'translations') return reply(test.runs);
      if (plugin === 'LintinKnowledge' && method === 'translate') {
        // The device writes RUNNING before the provider request and returns the audited latest run when it ends.
        const item = test.runs.find(run => run.language_code === options.languageCode);
        Object.assign(item, { status: 'RUNNING', error_message: null }); persist();
        await new Promise(resolve => setTimeout(resolve, test.translateDelay));
        if (test.translateFail) { Object.assign(item, { status: 'FAILED', error_message: '整集翻译未完成，请检查模型设置后重试。' }); persist(); return reply(item); }
        const [, label] = languages.find(([code]) => code === options.languageCode);
        const english = runs[0].output;
        Object.assign(item, { status: 'SUCCEEDED', needs_retry: false, error_message: null, output: { ...structuredClone(english), language_code: options.languageCode, language_label: label } });
        persist(); return reply(item);
      }
      if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 1,
        transcript: { episodeID: options.episodeID, taskID, revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', projectionID: null,
          segmentCount: sources.length, contentBytes: 1000 } } };
      if (plugin === 'LintinASR' && method === 'segments') return { ...options, segments: sources.slice(options.offset, options.offset + options.limit)
        .map((s, i) => ({ index: options.offset + i, start: s.start_seconds, end: s.end_seconds, text: s.text, speaker: s.speaker ?? null })) };
      return original(plugin, method, options);
    };
  }, { id, output: knowledge, sources: sentences, runs: nativeRuns, languages: LANGUAGES });
}

async function openTranslate(page) {
  const direct = page.locator('.episode-actions').getByRole('button', { name: '翻译', exact: true });
  if (await direct.isVisible()) await direct.click();
  else {
    await page.locator('.episode-actions .more-button').click();
    await page.getByRole('menuitem', { name: '翻译', exact: true }).click();
  }
  await page.locator('.episode-translate-dialog[data-state="open"]').waitFor();
}
async function closeTranslate(page) {
  await page.locator('.episode-translate-close').click();
  await page.locator('.episode-translate-backdrop').waitFor({ state: 'detached' });
}
const language = (page, label) => page.locator('.episode-translate-language').filter({ hasText: label });
async function selectTab(page, name) {
  await page.getByRole('tab', { name, exact: true }).click();
  if (name === '思维导图') await page.getByRole('tab', { name: '树状大纲', exact: true }).click();
  await settle(page);
  await page.waitForTimeout(name === '思维导图' ? 250 : 50);
}

async function parityStates(page, shot = async () => {}) {
  const states = {};
  // A ready workspace shows no processing surface on Web; the device must not add a stale status panel either.
  await page.getByRole('tab', { name: '摘要', exact: true }).waitFor();
  assert.equal(await page.locator('.episode-unprocessed').count(), 0, 'ready workspace has no processing surface');
  await openTranslate(page);
  states.motion = await layerAnimations(page, '.episode-translate-backdrop');
  states['dialog-ready'] = await snapshot(page, '.episode-translate-backdrop');
  await language(page, 'English').click();
  await page.locator('.episode-translate-language.is-active').filter({ hasText: 'English' }).waitFor();
  states['dialog-active'] = await snapshot(page, '.episode-translate-backdrop');
  await closeTranslate(page);
  states.actions = await snapshot(page, '.episode-actions');
  for (const tab of ['摘要', '关键词', '高亮', '思维导图', '逐字稿']) {
    await selectTab(page, tab);
    states[`bilingual-${tab}`] = await snapshot(page, '.workspace-content');
    if (tab === '摘要' || tab === '逐字稿') await shot(`bilingual-${tab === '摘要' ? 'summary' : 'transcript'}`);
  }
  await openTranslate(page);
  await page.locator('.episode-translate-only').click();
  states['dialog-only'] = await snapshot(page, '.episode-translate-backdrop');
  await closeTranslate(page);
  for (const tab of ['摘要', '逐字稿']) {
    await selectTab(page, tab);
    states[`only-${tab}`] = await snapshot(page, '.workspace-content');
    if (tab === '逐字稿') await shot('only-transcript');
  }
  await openTranslate(page);
  await page.locator('.episode-translate-hide').click();
  await closeTranslate(page);
  await selectTab(page, '摘要');
  states['hidden-摘要'] = await snapshot(page, '.workspace-content');
  return states;
}

async function knowledgeNavigationJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await translatedNativeEpisode(page);
  await page.goto(`${MOBILE}/#/dashboard/episodes/${id}`);
  const playCalls = () => page.evaluate(() => window.episodeTest.calls.filter(x => /play|seek/i.test(x.method)));
  const initialPlayCalls = await playCalls();
  const locations = [];
  for (const fullscreen of [false, true, false]) {
    await selectTab(page, '思维导图');
    await page.getByRole('tab', {name:'图形导图',exact:true}).click();
    await page.locator('.podcast-mindmap-graph[aria-busy="false"]').waitFor();
    if (fullscreen) await page.getByRole('button', {name:'全屏',exact:true}).click();
    await page.waitForTimeout(700);
    const target = page.locator('.mindmap-time-hit-target[data-locate-seconds]').first();
    const seconds = Number(await target.getAttribute('data-locate-seconds'));
    await target.scrollIntoViewIfNeeded();
    if (width < 1024) await target.tap(); else await target.click();
    const located = page.locator('.transcript-visual-block.located');
    await located.waitFor({timeout:5000});
    const source = await located.getAttribute('data-located-sentence-id');
    const nearest = sentences.map((s,i)=>({i,delta:Math.abs(s.start_seconds-seconds)})).sort((a,b)=>a.delta-b.delta)[0].i;
    assert.equal(Number(source), nearest, 'timestamp locates its source sentence');
    assert.equal(await page.locator('body.mindmap-fullscreen-open').count(), 0, 'locate exits fullscreen');
    locations.push({fullscreen,seconds,source});
    await page.waitForTimeout(450);
    const bounds = await located.boundingBox();
    assert.ok(bounds && bounds.y < (await page.viewportSize()).height && bounds.y + bounds.height > 0, 'located paragraph is visible');
    await page.screenshot({path:new URL(`${width}-locate-${fullscreen}.png`,folder).pathname});
  }
  await selectTab(page, '关键词');
  const route = page.url();
  for (const selector of ['.episode-keyword-title','.episode-keyword-description']) {
    const item=page.locator(selector).first();
    if (width<1024) await item.tap(); else await item.click();
    assert.equal(page.url(),route,'keywords never navigate');
  }
  assert.equal(await page.locator('.episode-keywords button').count(),0,'keywords expose no seek controls');
  assert.deepEqual(await playCalls(),initialPlayCalls,'locate and keywords never affect playback');
  await selectTab(page, '片段');
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await page.waitForTimeout(400);
  const clips = await page.evaluate(()=>{
    const related=document.querySelector('.related-episodes-track').getBoundingClientRect();
    const player=document.querySelector('.global-player')?.getBoundingClientRect();
    const nav=document.querySelector('.mobile-nav')?.getBoundingClientRect();
    return {bottom:related.bottom,occlusion:player?.top??nav?.top??innerHeight};
  });
  if (width<1024) assert.ok(clips.occlusion-clips.bottom<=24 && clips.occlusion>=clips.bottom,'short Clips ends near player with a safe gap: '+JSON.stringify(clips));
  await page.screenshot({path:new URL(`${width}-clips.png`,folder).pathname});
  await page.waitForTimeout(3000);
  assert.deepEqual(errors, []);
  await context.close();
  return {width,locations,clips,passed:true};
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await translatedNativeEpisode(page);
  const calls = method => page.evaluate(name => window.episodeTest.calls.filter(call => call.method === name).map(call => call.options), method);
  await page.goto(`${MOBILE}/#/dashboard/episodes/${id}`);
  await page.locator('.episode-hero h1').filter({ hasText: title }).waitFor();
  await openTranslate(page);
  // As on Web, choosing a language translates with the current model service: no second confirmation.
  await language(page, '한국어').click();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  await page.locator('.episode-translate-language.is-running').filter({ hasText: '한국어' }).waitFor();
  await page.locator('.episode-translate-running-notice').waitFor();
  await page.getByText('한국어 翻译已完成，可点击“使用”查看。').waitFor();
  const [request] = await calls('translate');
  assert.deepEqual({ ...request, requestID: undefined }, { episodeID: id, languageCode: 'ko', capabilityID: 'cap-1', confirmed: true, requestID: undefined });
  assert.match(request.requestID, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  await language(page, '한국어').click();
  await page.locator('.episode-translate-language.is-active').filter({ hasText: '한국어' }).waitFor();
  // A failed request is reconciled with the device record, shown once and never re-sent.
  await page.evaluate(() => {
    window.episodeTest.translateFail = true; window.episodeTest.translateDelay = 50;
    window.episodeTest.models[0] = { ...window.episodeTest.models[0], capabilityID: 'cap-2', model: 'next-model' };
  });
  await language(page, '日本語').click();
  await page.getByText(FAILED).first().waitFor();
  await page.locator('.episode-translate-language.is-failed').filter({ hasText: '日本語' }).waitFor();
  assert.equal((await calls('translate')).length, 2);
  assert.equal((await calls('translate'))[1].capabilityID, 'cap-2', 'each language action resolves the current Settings model');
  assert.equal(await page.getByText('日本語 翻译已完成，可点击“使用”查看。').count(), 0, 'FAILED is never announced as completed');
  // Without an enabled model service nothing is sent; the shared hook shows Web's own message.
  await page.evaluate(() => { window.episodeTest.models = []; });
  await language(page, '繁體中文').click();
  await page.getByText('请先在「设置 › 开发者」中启用模型服务。').waitFor();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.equal((await calls('translate')).length, 2);
  await closeTranslate(page);
  assert.equal((await page.locator('.episode-translation-code').textContent()).trim(), 'KO');
  // The per-episode choice persists; translated knowledge renders after reload.
  await page.reload();
  await page.locator('.episode-hero h1').filter({ hasText: title }).waitFor();
  await page.locator('.episode-translation-code').filter({ hasText: 'KO' }).waitFor();
  assert.deepEqual(await calls('translate'), [], 'a reload never re-sends a translation');
  await selectTab(page, '摘要');
  await page.locator('.workspace-content .episode-translation-secondary-copy').first().waitFor();
  const layout = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth }));
  await page.evaluate(({ id, knowledge }) => {
    const en = window.episodeTest.runs.find(run => run.language_code === 'en');
    en.needs_retry = true; en.output.mindmap = knowledge.mindmap;
    sessionStorage.setItem('translation-fixture-runs', JSON.stringify(window.episodeTest.runs));
    localStorage.setItem(`pnlab-episode-translation:${id}`, JSON.stringify({languageCode:'en',displayMode:'bilingual'}));
  }, { id, knowledge });
  await page.reload();
  await selectTab(page, '摘要');
  await page.locator('.summary-outline-list .episode-translation-secondary-copy').first().waitFor();
  assert.deepEqual(await calls('translate'), [], 'reading an incomplete translation must not send it');
  await openTranslate(page);
  assert.match(await language(page, 'English').innerText(), /重新翻译/);
  assert.equal(await language(page, 'English').isEnabled(), true, 'active incomplete results remain retryable');
  await language(page, 'English').click();
  await language(page, 'English').filter({hasText:'使用中'}).waitFor();
  assert.equal((await calls('translate')).length, 1, 'retry sends exactly one current-model request');
  await closeTranslate(page);
  await selectTab(page, '思维导图');
  assert.ok(await page.locator('.mindmap-outline-label-line.translation-block').count() > 2, 'all outline depths show translated labels');
  await page.getByRole('tab', {name:'图形导图',exact:true}).click();
  await page.locator('.podcast-mindmap-graph[aria-busy="false"]').waitFor();
  await page.evaluate(() => { document.documentElement.style.setProperty('--native-safe-top','62px'); document.documentElement.style.setProperty('--native-safe-right','12px'); });
  await page.getByRole('button',{name:'全屏',exact:true}).click();
  const fullscreen = await page.evaluate(() => {
    const rect = document.querySelector('.mindmap-fullscreen .mindmap-toolbar').getBoundingClientRect();
    return {top:rect.top,right:rect.right,viewport:document.documentElement.clientWidth,
      fab:getComputedStyle(document.querySelector('.episode-ask-fab')).visibility,
      icons:[...document.querySelectorAll('.mindmap-node-time-icon')].map(el=>getComputedStyle(el).position)};
  });
  assert.ok(fullscreen.top >= 70 && fullscreen.right <= fullscreen.viewport - 20, JSON.stringify(fullscreen));
  assert.equal(fullscreen.fab,'hidden', 'native fullscreen hides the assistant in portrait and landscape');
  assert.ok(fullscreen.icons.every(position=>position === 'static'), 'WebKit foreignObject icons must stay in their transformed node');
  await page.screenshot({path:new URL(`${width}-fullscreen-safe.png`,folder).pathname});
  await page.getByRole('button',{name:'退出全屏',exact:true}).click();
  assert.equal(await page.locator('body.mindmap-fullscreen-open').count(),0);
  assert.equal(await page.locator('.episode-ask-fab').evaluate(el=>getComputedStyle(el).visibility),'visible');
  await page.evaluate(() => { document.documentElement.style.removeProperty('--native-safe-top'); document.documentElement.style.removeProperty('--native-safe-right'); });
  await selectTab(page,'片段');
  const clips = await page.evaluate(() => {
    const panel = document.querySelector('.workspace-content-clips'), empty = document.querySelector('.episode-clips-empty');
    return {bottom:panel.getBoundingClientRect().bottom,emptyBottom:empty?.getBoundingClientRect().bottom,display:getComputedStyle(panel).display};
  });
  assert.equal(clips.display,'flow-root');
  assert.ok(clips.bottom-clips.emptyBottom>=39,'empty-state bottom margin must remain inside the growing content');
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(errors, []);
  await context.close();
  return { width, passed: true };
}

const engine = process.env.LINTIN_UI_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const browser = await (engine === 'webkit' ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'chrome', headless: true }));
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of (process.env.LINTIN_UI_JOURNEY_ONLY || process.env.LINTIN_UI_KNOWLEDGE_ONLY) ? [] : widths) {
    console.log('Translation parity', width);
    const sides = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], audit = createEpisodeRouteCssAudit();
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') {
        await installEpisodeRouteCssFixtureRoutes(page, fixture, audit, WEB);
        await page.route(`**/api/episodes/${id}/translations`, route => route.request().method() === 'GET'
          ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(webRuns) }) : route.fallback());
        // No stored speaker names: both sides show the transcript's own speaker labels.
        await page.route(`**/api/episodes/${id}/speakers`, route => route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ episode_id: id, speakers: {} }) }));
        await page.goto(`${WEB}/dashboard/episodes/${id}`);
      } else { await translatedNativeEpisode(page); await page.goto(`${MOBILE}/#/dashboard/episodes/${id}`); }
      await page.locator('.episode-hero h1').filter({ hasText: title }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const states = await parityStates(page, name => width === 390 ? page.screenshot({ path: new URL(`${width}-${side}-${name}.png`, folder).pathname }) : undefined);
      // Late timers (e.g. a graph fit after the mind map unmounted) surface here instead of after the side closes.
      await page.waitForTimeout(3000);
      await page.screenshot({ path: new URL(`${width}-${side}.png`, folder).pathname });
      sides[side] = { states, errors, audit, context };
    }
    const names = Object.keys(sides.web.states).filter(name => name !== 'motion');
    report.parity.push({ width, comparisons: names.map(name => compare(`${width}:${name}`, sides.web.states[name], sides.mobile.states[name])),
      motionEqual: JSON.stringify(sides.web.states.motion) === JSON.stringify(sides.mobile.states.motion),
      motion: { web: sides.web.states.motion, mobile: sides.mobile.states.motion },
      webErrors: sides.web.errors, mobileErrors: sides.mobile.errors, forbidden: sides.web.audit.forbiddenRequests ?? [] });
    await sides.web.context.close(); await sides.mobile.context.close();
  }
  for (const width of widths) { console.log('Translation journey', width); report.journey.push(await (process.env.LINTIN_UI_KNOWLEDGE_ONLY ? knowledgeNavigationJourney : mobileJourney)(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...(entry.motionEqual ? [] : [`${entry.width} motion`]),
  ...entry.webErrors, ...entry.mobileErrors, ...entry.forbidden.filter(item => item.path.includes('/translations'))]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
else console.log('PASS', report.parity.map(entry => `${entry.width}: ${entry.comparisons.map(item => `${item.label.split(':')[1]} ${item.nodes}n ${item.maxGeometry.toFixed(3)}px`).join(', ')}`).join('\n'));
