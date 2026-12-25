#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-episode-translation-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    const knowledge = detail.ai?.knowledge?.output;
    if (detail.quality?.workspace_ready
      && detail.sentences?.length
      && knowledge?.summary
      && knowledge?.takeaways?.length
      && knowledge?.mindmap
      && knowledge?.keywords?.length
      && knowledge?.highlights?.length) return detail;
  }
  throw new Error("Translation matrix needs one processed episode with complete AI knowledge and transcript sentences.");
}

function translatedText(value) {
  return value ? `译文｜${value}` : "";
}

function translatedMindmap(node) {
  if (typeof node === "string") return translatedText(node);
  return {
    ...node,
    name: translatedText(node?.name || ""),
    children: (node?.children || []).map(translatedMindmap),
  };
}

function translatedOutput(detail, languageCode = "zh-Hans", languageLabel = "简体中文", shortCode = "简") {
  const source = detail.ai.knowledge.output;
  return {
    language_code: languageCode,
    language_label: languageLabel,
    summary: translatedText(source.summary || ""),
    takeaways: (source.takeaways || []).map(translatedText),
    outline: (source.outline || []).map((item) => ({
      title: translatedText(item.title || ""),
      preview: translatedText(item.preview || ""),
    })),
    mindmap: translatedMindmap(source.mindmap),
    keywords: (source.keywords || []).map((item) => ({
      keyword: translatedText(item.keyword || ""),
      explanation: translatedText(item.explanation || ""),
    })),
    highlights: (source.highlights || []).map((item) => ({
      text: translatedText(item.text || ""),
      reason: translatedText(item.reason || ""),
    })),
    qa: (source.qa || []).map((item) => ({
      question: translatedText(item.question || ""),
      answer: translatedText(item.answer || ""),
    })),
    transcript: detail.sentences.map((sentence) => ({
      sentence_id: String(sentence.id),
      text: translatedText(sentence.text || ""),
    })),
  };
}

function missingTranslationRuns() {
  return [
    { language_code: "en", language_label: "English", short_code: "EN", status: "MISSING" },
    { language_code: "zh-Hans", language_label: "简体中文", short_code: "简", status: "MISSING" },
    { language_code: "zh-Hant", language_label: "繁體中文", short_code: "繁", status: "MISSING" },
    { language_code: "ja", language_label: "日本語", short_code: "JP", status: "MISSING" },
    { language_code: "ko", language_label: "한국어", short_code: "KO", status: "MISSING" },
  ];
}

function fail(failures, condition, message) {
  if (condition) failures.push(message);
}

async function openTranslationDialog(page) {
  await page.locator('.episode-actions-right button[aria-label="翻译"], .episode-actions-right button[aria-label="Translate"]').click();
  await page.waitForSelector(".episode-translate-dialog[data-state='open']", { state: "visible" });
  return page.locator(".episode-translate-dialog");
}

async function closeTranslationDialog(page, dialog) {
  await dialog.getByRole("button", { name: /关闭|Close/ }).click();
  await page.waitForSelector(".episode-translate-dialog", { state: "detached" });
}

async function selectTab(page, label) {
  await page.getByRole("tab", { name: label }).click();
  await page.waitForTimeout(80);
}

async function visibleCount(locator) {
  let count = 0;
  for (const element of await locator.all()) if (await element.isVisible()) count += 1;
  return count;
}

async function checkEpisodeReadingSize(page, viewport, failures) {
  const mobile = viewport.width < 1024;
  const sizes = [
    ["s", mobile ? "14px" : "16px", mobile ? "20px" : "24px"],
    ["m", mobile ? "16px" : "18px", mobile ? "24px" : "28px"],
    ["l", mobile ? "18px" : "20px", "28px"],
    ["xl", mobile ? "20px" : "24px", mobile ? "28px" : "32px"],
  ];
  const check = async (selector, size, line, label) => {
    const actual = await page.locator(selector).first().evaluate(e => {
      const style = getComputedStyle(e);
      return [style.fontSize, style.lineHeight];
    });
    fail(failures, actual[0] !== size || (line && actual[1] !== line), `${viewport.name}: ${label} ${actual.join("/")} at ${size}`);
  };
  for (const [tier, size, line] of sizes) {
    await page.evaluate(value => { document.documentElement.dataset.contentSize = value; }, tier);
    await selectTab(page, /摘要|Summary/);
    await check(".summary-lead", size, null, "Summary");
    await check(".summary-takeaway-list li", size, line, "Takeaways");
    await check(".summary-outline-copy > h3", size, line, "Outline");
    await check(".qa-question-row h3", size, line, "Q&A question");
    await check(".qa-answer p", size, line, "Q&A answer");
    await selectTab(page, /思维导图|Mind map/);
    await page.getByRole("tab", { name: /树状大纲|Tree outline/ }).click();
    await check(".mindmap-outline-node-label", size, line, "Mindmap outline");
    await page.getByRole("tab", { name: /图形导图|Graph mind map/ }).click();
    await check(".mindmap-node-line", "16px", "20px", "Mindmap graph");
    await selectTab(page, /关键词|Keywords/);
    await check(".episode-keyword-title", size, line, "Keyword title");
    await check(".episode-keyword-description", size, line, "Keyword description");
    await selectTab(page, /高亮|Highlights/);
    await check(".episode-highlight-card blockquote", size, line, "Highlights");
    await selectTab(page, /节目说明|Shownotes/);
    await check(".shownotes-prose", "16px", "28px", "Source Shownotes");
    await selectTab(page, /逐字稿|Transcript/);
    await check(".transcript-turn-copy", size, null, "Transcript");
    await check(".transcript-turn-translation", size, null, "Translated transcript");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    fail(failures, overflow > 0, `${viewport.name}: ${tier} reading size overflows by ${overflow}px`);
  }
  await page.evaluate(() => { document.documentElement.dataset.contentSize = "m"; });
}

async function transcriptRailState(page) {
  return page.evaluate(() => {
    const speakerBlocks = [...document.querySelectorAll(".transcript-turn.starts-speaker-turn")];
    const continuationBlocks = [...document.querySelectorAll(".transcript-turn:not(.starts-speaker-turn)")];
    const linePairs = [];
    for (const tone of [0, 1, 2, 3]) {
      const line = document.querySelector(`.transcript-turn.speaker-tone-${tone} .transcript-turn-time-line`);
      const block = line?.closest(".transcript-turn");
      if (!line || !block) continue;
      const probe = document.createElement("span");
      probe.style.color = getComputedStyle(block).getPropertyValue("--speaker-color");
      document.body.append(probe);
      const speakerColor = getComputedStyle(probe).color;
      probe.remove();
      linePairs.push({
        tone,
        lineColor: getComputedStyle(line).backgroundColor,
        speakerColor,
      });
    }
    const line = document.querySelector(".transcript-turn-time-line");
    const lineRect = line?.getBoundingClientRect();
    const blockRect = line?.closest(".transcript-turn")?.getBoundingClientRect();
    return {
      speakerBlocks: speakerBlocks.length,
      speakerBlocksWithLine: speakerBlocks.filter((block) => block.querySelector(".transcript-turn-time-line")).length,
      continuationBlocks: continuationBlocks.length,
      continuationBlocksWithLine: continuationBlocks.filter((block) => block.querySelector(".transcript-turn-time-line")).length,
      line: lineRect && blockRect ? {
        width: +lineRect.width.toFixed(2),
        height: +lineRect.height.toFixed(2),
        left: +(lineRect.left - blockRect.left).toFixed(2),
      } : null,
      linePairs,
    };
  });
}

async function runViewport(browser, sourceDetail, viewport) {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
  });
  const page = await context.newPage();
  const failures = [];
  const translationRequests = [];
  const forbiddenAIRequests = [];
  const detail = structuredClone(sourceDetail);
  // Use an English transcript projection so this matrix explicitly protects
  // the regression where Simplified Chinese disappeared for English episodes.
  detail.sentences = detail.sentences.map((sentence, index) => ({
    ...sentence,
    text: `This is an English fixture sentence ${index + 1}.`,
  }));
  const providerId = 9091;
  detail.ai.settings = {
    enabled: true,
    configured: true,
    active_provider_id: providerId,
    providers: [{
      id: providerId,
      provider_name: "Matrix LLM",
      model: "fixture-translation-model",
      enabled: true,
      is_active: true,
      has_api_key: true,
    }],
  };
  const output = translatedOutput(detail, "zh-Hans", "简体中文", "简");
  let translations = missingTranslationRuns();

  await page.route((url) => url.pathname === `/api/episodes/${detail.episode.id}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(detail),
  }));
  await page.route((url) => url.pathname === `/api/episodes/${detail.episode.id}/translations`, async (route) => {
    if (route.request().method() === "GET") {
      const staleLanguageMetadata = translations.map((item) => item.language_code === "zh-Hans"
        ? { ...item, language_label: "中文", short_code: "中" }
        : item);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(staleLanguageMetadata) });
      return;
    }
    const body = route.request().postDataJSON();
    translationRequests.push(body);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 900));
    const completed = {
      language_code: "zh-Hans",
      // Simulate a stale historical API payload. The UI must still expose the
      // canonical Podwise-aligned label and short code.
      language_label: "中文",
      short_code: "中",
      status: "SUCCEEDED",
      run_id: "matrix-translation-run",
      provider_id: providerId,
      provider: "Matrix LLM",
      model: "fixture-translation-model",
      prompt_version: "episode-translation-v2-whole-context-shape-safe",
      latency_ms: 900,
      output,
    };
    translations = translations.map((item) => item.language_code === "zh-Hans" ? completed : item);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(completed) });
  });
  await page.route("**/api/ask", (route) => {
    forbiddenAIRequests.push(route.request().url());
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "Translation matrix must not call Ask." }) });
  });
  await page.route("**/api/episodes/*/ai", (route) => {
    forbiddenAIRequests.push(route.request().url());
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "Translation matrix must not call episode AI." }) });
  });

  try {
    await page.goto(new URL(`/dashboard/episodes/${detail.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(".episode-workspace", { state: "visible" });
    const dialog = await openTranslationDialog(page);
    await page.waitForTimeout(220);
    const dialogStyle = await dialog.evaluate((element) => {
      const style = getComputedStyle(element);
      return { width: element.getBoundingClientRect().width, animationDuration: style.animationDuration };
    });
    fail(failures, translationRequests.length !== 0, `${viewport.name}: opening Translation triggered a request`);
    fail(failures, await dialog.getByRole("button", { name: /简体中文/ }).count() !== 1, `${viewport.name}: English source did not expose Simplified Chinese`);
    fail(failures, viewport.width > 600 && Math.abs(dialogStyle.width - 512) > 1, `${viewport.name}: desktop dialog width is ${dialogStyle.width}`);
    fail(failures, dialogStyle.animationDuration !== "0.2s", `${viewport.name}: dialog animation duration is ${dialogStyle.animationDuration}`);

    const targetLanguage = dialog.getByRole("button", { name: /简体中文/ });
    await targetLanguage.click();
    await page.waitForSelector('.episode-translate-language[aria-busy="true"] .episode-translate-spinner', { state: "visible" });
    fail(failures, translationRequests.length !== 1, `${viewport.name}: explicit Translate produced ${translationRequests.length} requests`);
    fail(failures, translationRequests[0]?.language_code !== "zh-Hans" || translationRequests[0]?.provider_id !== providerId, `${viewport.name}: translation request lost language/provider scope`);
    await closeTranslationDialog(page, dialog);

    const reopened = await openTranslationDialog(page);
    fail(failures, await reopened.locator('.episode-translate-language[aria-busy="true"]').count() !== 1, `${viewport.name}: closing the dialog lost the running state`);
    await reopened.getByRole("button", { name: /简体中文/ }).waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll(".episode-translate-language")].find((element) => element.textContent?.includes("简体中文"));
      return Boolean(row && row.getAttribute("aria-busy") !== "true" && /已完成|Ready/.test(row.textContent || ""));
    });
    fail(failures, await reopened.getByRole("button", { name: /简体中文/ }).isDisabled(), `${viewport.name}: completed language row stayed disabled`);
    await reopened.getByRole("button", { name: /简体中文/ }).click();
    await page.waitForSelector(".episode-translation-code", { state: "visible" });
    // The trigger animates its border/background after the language row is
    // applied; sample the settled state instead of a mid-transition frame.
    await page.waitForTimeout(240);
    fail(failures, (await page.locator(".episode-translation-code").innerText()).trim() !== "简", `${viewport.name}: active language badge is not 简`);
    fail(failures, await page.locator('[data-translation-trigger][data-active-language="zh-Hans"]').count() !== 1, `${viewport.name}: active translation trigger did not expose Simplified Chinese state`);
    const activeTriggerStyle = await page.locator("[data-translation-trigger]").evaluate((element) => {
      const trigger = getComputedStyle(element);
      const badge = element.querySelector(".episode-translation-code");
      const badgeStyle = badge ? getComputedStyle(badge) : null;
      const triggerRect = element.getBoundingClientRect();
      const badgeRect = badge?.getBoundingClientRect();
      return {
        position: trigger.position,
        borderColor: trigger.borderTopColor,
        background: trigger.backgroundColor,
        badgePosition: badgeStyle?.position || null,
        badgeRect: badgeRect ? { top: badgeRect.top, triggerTop: triggerRect.top } : null,
      };
    });
    fail(failures, activeTriggerStyle.position !== "relative", `${viewport.name}: active translation trigger is not a positioned control`);
    fail(failures, activeTriggerStyle.borderColor === "rgb(233, 226, 216)", `${viewport.name}: active translation trigger kept the inactive border`);
    fail(failures, activeTriggerStyle.badgePosition !== "absolute" || !activeTriggerStyle.badgeRect || activeTriggerStyle.badgeRect.top >= activeTriggerStyle.badgeRect.triggerTop, `${viewport.name}: active translation badge is not above the trigger`);
    await closeTranslationDialog(page, reopened);

    const summary = page.locator(".workspace-content-summary");
    fail(failures, await visibleCount(summary.locator(".episode-translation-source-copy")) === 0, `${viewport.name}: bilingual Summary lost source copy`);
    fail(failures, await visibleCount(summary.locator(".episode-translation-secondary-copy")) === 0, `${viewport.name}: bilingual Summary lost translated copy`);
    const summaryStyle = await summary.evaluate((root) => {
      const block = root.querySelector(".summary-lead > .episode-translation-secondary-copy");
      const takeaways = [...root.querySelectorAll(".summary-takeaway-list > li")];
      const question = root.querySelector(".qa-question-row .episode-translation-secondary-copy");
      const answer = root.querySelector(".qa-answer .episode-translation-secondary-copy");
      const style = block && getComputedStyle(block);
      return {
        leadGap: style?.marginTop,
        leadRadius: style?.borderRadius,
        takeawayPairs: takeaways.filter(e => e.classList.contains("episode-translation-secondary-copy") && e.previousElementSibling?.tagName === "LI").length,
        takeawayRadius: takeaways.find(e => e.classList.contains("episode-translation-secondary-copy")) && getComputedStyle(takeaways.find(e => e.classList.contains("episode-translation-secondary-copy"))).borderRadius,
        questionPrefix: question?.textContent.slice(0, 2),
        answerPrefix: answer?.textContent.slice(0, 2),
      };
    });
    fail(failures, summaryStyle.leadGap !== "0px" || summaryStyle.leadRadius !== "2px", `${viewport.name}: Summary bilingual block geometry drifted`);
    fail(failures, summaryStyle.takeawayPairs === 0 || summaryStyle.takeawayRadius !== "2px", `${viewport.name}: Takeaways are not paired list items`);
    fail(failures, summaryStyle.questionPrefix !== "Q:" || summaryStyle.answerPrefix !== "A:", `${viewport.name}: translated Q&A lost its prefixes`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-summary-bilingual.png`), fullPage: false });

    await selectTab(page, /思维导图|Mind map/);
    await page.getByRole("tab", { name: /树状大纲|Tree outline/ }).click();
    await page.waitForSelector(".podcast-mindmap-outline", { state: "visible" });
    fail(failures, !(await page.locator(".podcast-mindmap-outline").innerText()).includes("译文｜"), `${viewport.name}: Mindmap did not project the translation`);
    const outlineRail = await page.locator(".podcast-mindmap-outline .mindmap-outline-label-line.translation-block").first().evaluate(e => ({ border: getComputedStyle(e).borderLeftWidth, radius: getComputedStyle(e).borderRadius, padding: getComputedStyle(e).paddingLeft }));
    fail(failures, outlineRail.border !== "4px" || outlineRail.radius !== "2px" || outlineRail.padding !== "8px", `${viewport.name}: Mindmap outline translation rail drifted`);
    const childFlow = await page.locator(".podcast-mindmap-outline .mindmap-outline-branches .mindmap-outline-node-label:has(> .translation-block)").first().evaluate(label => {
      const source = label.querySelector(".mindmap-outline-label-line:not(.translation-block)").getBoundingClientRect();
      const translated = label.querySelector(".translation-block").getBoundingClientRect();
      return { sourceX: source.x, sourceBottom: source.bottom, translatedX: translated.x, translatedTop: translated.top };
    });
    fail(failures, Math.abs(childFlow.sourceX - childFlow.translatedX) > 1 || childFlow.translatedTop < childFlow.sourceBottom - 1, `${viewport.name}: Mindmap child translation is beside its source`);
    if (viewport.width < 1024) {
      const outlineFlow = await page.locator(".podcast-mindmap-outline > ol > li").first().evaluate(root => {
        const topic = root.querySelector(".mindmap-outline-topic");
        const source = root.querySelector(".mindmap-outline-label-line:not(.translation-block)");
        const translated = root.querySelector(".mindmap-outline-label-line.translation-block");
        return { topicX: topic.getBoundingClientRect().x, sourceBottom: source.getBoundingClientRect().bottom, translatedX: translated.getBoundingClientRect().x, translatedTop: translated.getBoundingClientRect().top };
      });
      fail(failures, Math.abs(outlineFlow.translatedX - outlineFlow.topicX) > 1 || outlineFlow.translatedTop < outlineFlow.sourceBottom - 1, `${viewport.name}: Mindmap root translation wraps beside the timestamp/source`);
    }
    await page.getByRole("tab", { name: /图形导图|Graph mind map/ }).click();
    await page.locator(".mindmap-node-line.is-translation").first().waitFor({ state: "visible" });
    fail(failures, await visibleCount(page.locator(".mindmap-node-line.is-translation")) === 0, `${viewport.name}: Mindmap graph lost translated labels`);
    const graphType = await page.locator(".mindmap-node-line.is-translation").first().evaluate(e => ({ source: getComputedStyle(e.previousElementSibling).fontSize, translated: getComputedStyle(e).fontSize, rail: getComputedStyle(e).borderLeftWidth }));
    fail(failures, graphType.translated !== graphType.source || graphType.rail !== "4px", `${viewport.name}: Mindmap graph translation type/rail drifted`);

    await selectTab(page, /关键词|Keywords/);
    const keywordStyle = await page.locator(".episode-keyword-copy > .episode-translation-secondary-copy").first().evaluate(e => ({ border: getComputedStyle(e).borderLeftWidth, margin: getComputedStyle(e).marginLeft, radius: getComputedStyle(e).borderRadius, background: getComputedStyle(e).backgroundColor, font: getComputedStyle(e).fontSize, line: getComputedStyle(e).lineHeight }));
    fail(failures, keywordStyle.border !== "0px" || keywordStyle.margin !== "12px" || keywordStyle.radius !== "4px" || keywordStyle.background === "rgba(0, 0, 0, 0)", `${viewport.name}: Keyword title badge geometry/fill drifted`);
    if (viewport.width < 1024) fail(failures, keywordStyle.font !== "16px" || keywordStyle.line !== "24px", `${viewport.name}: Keyword title is too large on mobile/tablet`);
    fail(failures, await visibleCount(page.locator(".workspace-content-keywords .episode-translation-secondary-copy")) === 0, `${viewport.name}: Keywords did not render bilingual copy`);

    await selectTab(page, /高亮|Highlights/);
    const highlightTranslation = page.locator(".episode-highlight-translation").first();
    fail(failures, await visibleCount(page.locator(".episode-highlight-translation")) === 0, `${viewport.name}: Highlights did not render bilingual copy`);
    if (await highlightTranslation.count()) {
      const border = await highlightTranslation.evaluate((element) => getComputedStyle(element).borderLeftWidth);
      fail(failures, border !== "4px", `${viewport.name}: translated Highlight rail is ${border}`);
      const highlightStyle = await highlightTranslation.evaluate(e => ({ tag: e.tagName, sibling: e.previousElementSibling?.tagName, margin: getComputedStyle(e).marginTop, padding: getComputedStyle(e).padding, radius: getComputedStyle(e).borderRadius }));
      fail(failures, highlightStyle.tag !== "BLOCKQUOTE" || highlightStyle.sibling !== "BLOCKQUOTE" || highlightStyle.margin !== "0px" || highlightStyle.padding !== "8px 12px" || highlightStyle.radius !== "2px", `${viewport.name}: Highlights bilingual quote geometry drifted`);
    }

    await selectTab(page, /逐字稿|Transcript/);
    await page.waitForSelector(".transcript-turn-translation", { state: "visible" });
    fail(failures, await visibleCount(page.locator(".transcript-turn-copy")) === 0, `${viewport.name}: bilingual Transcript lost source copy`);
    fail(failures, await visibleCount(page.locator(".transcript-turn-translation")) === 0, `${viewport.name}: bilingual Transcript lost translated copy`);
    const transcriptTranslation = await page.locator(".transcript-turn-translation").first().evaluate(e => ({ color: getComputedStyle(e).color, muted: getComputedStyle(document.documentElement).getPropertyValue("--text-secondary").trim(), margin: getComputedStyle(e).marginTop, radius: getComputedStyle(e).borderRadius }));
    fail(failures, transcriptTranslation.margin !== "4px" || transcriptTranslation.radius !== "2px", `${viewport.name}: Transcript translation spacing drifted`);
    if (viewport.width < 1024) {
      const readingType = await page.locator(".transcript-turn").first().evaluate(turn => {
        const source = turn.querySelector(".transcript-turn-copy");
        const translated = turn.querySelector(".transcript-turn-translation");
        return { sourceX: source.getBoundingClientRect().x, translationX: translated.getBoundingClientRect().x, sourceFont: getComputedStyle(source).fontSize, translationFont: getComputedStyle(translated).fontSize, translationLine: getComputedStyle(translated).lineHeight };
      });
      fail(failures, readingType.sourceFont !== "16px" || readingType.translationFont !== "16px" || readingType.translationLine !== "26px" || Math.abs(readingType.sourceX - readingType.translationX) > 1, `${viewport.name}: Transcript source/translation size or left edge drifted`);
    }
    const railState = await transcriptRailState(page);
    fail(failures, railState.speakerBlocksWithLine !== 0, `${viewport.name}: ${railState.speakerBlocksWithLine} speaker-heading blocks still show a time rail`);
    fail(failures, railState.continuationBlocks > 0 && railState.continuationBlocksWithLine !== railState.continuationBlocks, `${viewport.name}: continuation blocks are missing time rails`);
    fail(failures, railState.line && (railState.line.width !== 4 || railState.line.height !== 24 || railState.line.left !== 22), `${viewport.name}: time rail geometry is ${JSON.stringify(railState.line)}`);
    fail(failures, railState.linePairs.some((pair) => pair.lineColor !== pair.speakerColor), `${viewport.name}: time rail color drifted from the matching speaker tone`);
    const transcriptTimeButtons = page.locator(".transcript-turn-time");
    if (await transcriptTimeButtons.count() > 4) {
      await transcriptTimeButtons.nth(Math.min(8, (await transcriptTimeButtons.count()) - 1)).click();
      await page.waitForTimeout(180);
      const followState = await page.evaluate(() => {
        const active = document.querySelector(".transcript-turn-translation span.active");
        const reader = active?.closest(".sentence-transcript");
        const player = document.querySelector<HTMLElement>(".global-player");
        const activeRect = active?.getBoundingClientRect();
        const readerRect = reader?.getBoundingClientRect();
        const playerRect = player && getComputedStyle(player).display !== "none"
          ? player.getBoundingClientRect()
          : null;
        return {
          active: activeRect ? { top: activeRect.top, bottom: activeRect.bottom } : null,
          reader: readerRect ? { top: readerRect.top, bottom: readerRect.bottom } : null,
          playerTop: playerRect?.top ?? null,
        };
      });
      fail(failures, !followState.active, `${viewport.name}: bilingual playback did not expose an active translated sentence`);
      if (followState.active && followState.reader) {
        fail(failures, followState.active.top < followState.reader.top - 1, `${viewport.name}: active translation escaped above the transcript reader`);
        fail(failures, followState.active.bottom > (followState.playerTop ?? followState.reader.bottom) - 8, `${viewport.name}: active translation was covered by the fixed player`);
      }
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-transcript-bilingual.png`), fullPage: false });
    await checkEpisodeReadingSize(page, viewport, failures);

    let modeDialog = await openTranslationDialog(page);
    await modeDialog.getByRole("button", { name: /仅显示翻译|Show Translation Only/ }).click();
    await closeTranslationDialog(page, modeDialog);
    fail(failures, await visibleCount(page.locator(".transcript-turn-copy")) !== 0, `${viewport.name}: translation-only Transcript still shows source copy`);
    fail(failures, await visibleCount(page.locator(".transcript-turn-translation")) === 0, `${viewport.name}: translation-only Transcript lost translated copy`);
    fail(failures, await visibleCount(page.locator(".transcript-turn-time")) === 0, `${viewport.name}: translation-only Transcript lost timestamps`);
    fail(failures, railState.speakerBlocks > 0 && await visibleCount(page.locator(".transcript-speaker-heading")) === 0, `${viewport.name}: translation-only Transcript lost speaker headings`);

    modeDialog = await openTranslationDialog(page);
    await modeDialog.getByRole("button", { name: /隐藏翻译|Hide Translation/ }).click();
    await closeTranslationDialog(page, modeDialog);
    fail(failures, await visibleCount(page.locator(".transcript-turn-translation")) !== 0, `${viewport.name}: Hide Translation left translated transcript visible`);
    fail(failures, await visibleCount(page.locator(".transcript-turn-copy")) === 0, `${viewport.name}: Hide Translation also hid source transcript`);

    modeDialog = await openTranslationDialog(page);
    fail(
      failures,
      await modeDialog.locator(".episode-translate-hide").isDisabled() !== true,
      `${viewport.name}: Hide Translation stayed enabled after the target was cleared`,
    );
    fail(failures, await page.locator(".episode-translation-code").count() !== 0, `${viewport.name}: Hide Translation left the target badge on the trigger`);
    fail(failures, await page.locator('[data-translation-trigger][data-active-language]').count() !== 0, `${viewport.name}: Hide Translation left an active target on the trigger`);
    fail(failures, await modeDialog.locator('.episode-translate-language.is-active').count() !== 0, `${viewport.name}: Hide Translation left the target row active`);
    await closeTranslationDialog(page, modeDialog);
    await selectTab(page, /节目说明|Show notes/);
    fail(failures, (await page.locator(".workspace-content-shownotes").innerText()).includes("译文｜"), `${viewport.name}: Shownotes were incorrectly translated`);

    if (viewport.width >= 1024) {
      modeDialog = await openTranslationDialog(page);
      await modeDialog.getByRole("button", { name: /简体中文/ }).click();
      await closeTranslationDialog(page, modeDialog);
      await selectTab(page, /逐字稿|Transcript/);
      await page.getByRole("button", { name: /逐字稿双栏|Transcript split view/ }).click();
      await page.waitForSelector(".workspace-side-panel .transcript-turn-translation", { state: "visible" });
      fail(failures, await visibleCount(page.locator(".workspace-side-panel .transcript-turn-translation")) === 0, `${viewport.name}: split Transcript lost translated copy`);
      fail(failures, await visibleCount(page.locator(".workspace-side-panel .transcript-turn-time")) === 0, `${viewport.name}: split Transcript lost timestamps`);
    }

    const viewportState = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      visualWidth: window.visualViewport?.width || innerWidth,
      visualOffsetLeft: window.visualViewport?.offsetLeft || 0,
    }));
    fail(failures, viewportState.scrollWidth !== viewportState.clientWidth, `${viewport.name}: horizontal overflow ${viewportState.scrollWidth - viewportState.clientWidth}px`);
    fail(failures, viewport.width <= 768 && Math.abs(viewportState.visualWidth - viewport.width) > 1, `${viewport.name}: visual viewport width is ${viewportState.visualWidth}`);
    fail(failures, forbiddenAIRequests.length !== 0, `${viewport.name}: unrelated AI requests fired: ${forbiddenAIRequests.join(", ")}`);
    fail(failures, translationRequests.length !== 1, `${viewport.name}: translation flow made ${translationRequests.length} POSTs`);

    return { viewport, railState, viewportState, translationRequests, forbiddenAIRequests, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.stack || error.message : String(error));
    return { viewport, translationRequests, forbiddenAIRequests, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const detail = await resolveEpisode();
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, detail, viewport));
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
const report = { generatedAt: new Date().toISOString(), baseUrl, episodeId: detail.episode.id, results, failures };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

if (failures.length) {
  console.error(`Episode Translation matrix failed with ${failures.length} issue(s).`);
  for (const failure of failures) console.error(`- ${failure}`);
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Episode Translation matrix passed ${results.length}/${viewports.length} viewports.`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
