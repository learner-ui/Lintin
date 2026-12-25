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
const outputDir = join(artifactRoot, `${runStamp}-episode-chat-matrix`);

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
    if (detail.quality?.workspace_ready && detail.sentences?.length) {
      return { id: episode.id, title: episode.title };
    }
  }
  throw new Error("Episode Chat matrix needs one processed episode with transcript sentences.");
}

function near(value, target, tolerance = 1) {
  return Number.isFinite(value) && Math.abs(value - target) <= tolerance;
}

function pushIf(failures, condition, message) {
  if (condition) failures.push(message);
}

async function readState(page) {
  return page.evaluate(() => {
    const readRect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: +value.x.toFixed(2),
        y: +value.y.toFixed(2),
        width: +value.width.toFixed(2),
        height: +value.height.toFixed(2),
        right: +value.right.toFixed(2),
        bottom: +value.bottom.toFixed(2),
      };
    };
    const trigger = document.querySelector(".episode-ask-fab");
    const layer = document.querySelector(".episode-chat-layer");
    const panel = document.querySelector(".episode-chat-panel");
    const composer = document.querySelector(".episode-chat-composer-shell textarea");
    const composerShell = document.querySelector(".episode-chat-composer-shell");
    const panelStyle = panel ? getComputedStyle(panel) : null;
    const triggerStyle = trigger ? getComputedStyle(trigger) : null;
    const composerStyle = composer ? getComputedStyle(composer) : null;
    const composerShellStyle = composerShell ? getComputedStyle(composerShell) : null;
    const bottomPoint = panel ? document.elementsFromPoint(
      panel.getBoundingClientRect().left + Math.min(24, panel.getBoundingClientRect().width / 2),
      panel.getBoundingClientRect().bottom - 8,
    ) : [];
    const devPortal = document.querySelector("nextjs-portal");
    const devBadge = devPortal?.shadowRoot?.querySelector("[data-next-badge]");
    return {
      viewport: {
        innerWidth,
        innerHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: window.visualViewport?.width || innerWidth,
        visualOffsetLeft: window.visualViewport?.offsetLeft || 0,
      },
      trigger: {
        tag: trigger?.tagName || null,
        href: trigger?.getAttribute("href") || null,
        rect: readRect(trigger),
        expanded: trigger?.getAttribute("aria-expanded"),
        controls: trigger?.getAttribute("aria-controls"),
        opacity: triggerStyle?.opacity || null,
        transform: triggerStyle?.transform || null,
      },
      layerState: layer?.getAttribute("data-state") || null,
      layerAriaHidden: layer?.getAttribute("aria-hidden") || null,
      panel: {
        rect: readRect(panel),
        role: panel?.getAttribute("role") || null,
        id: panel?.id || null,
        animationName: panelStyle?.animationName || null,
        animationDuration: panelStyle?.animationDuration || null,
        animationTiming: panelStyle?.animationTimingFunction || null,
        zIndex: panelStyle?.zIndex || null,
      },
      composer: {
        rect: readRect(composer),
        height: composerStyle?.height || null,
        overflowY: composerStyle?.overflowY || null,
        outlineStyle: composerStyle?.outlineStyle || null,
        outlineWidth: composerStyle?.outlineWidth || null,
        outlineOffset: composerStyle?.outlineOffset || null,
        borderWidth: composerStyle?.borderWidth || null,
        boxShadow: composerStyle?.boxShadow || null,
      },
      composerShell: {
        rect: readRect(composerShell),
        borderRadius: composerShellStyle?.borderRadius || null,
        backgroundColor: composerShellStyle?.backgroundColor || null,
      },
      bodyOverflow: getComputedStyle(document.body).overflow,
      activeClass: document.activeElement?.className || document.activeElement?.tagName || null,
      userMessages: document.querySelectorAll(".episode-chat-message.is-user").length,
      assistantMessages: document.querySelectorAll(".episode-chat-message.is-assistant").length,
      thinking: Boolean(document.querySelector(".episode-chat-thinking")),
      error: Boolean(document.querySelector(".episode-chat-error")),
      confirm: Boolean(document.querySelector(".episode-chat-confirm")),
      nextDevError: devBadge?.getAttribute("data-error") === "true",
      hitClasses: bottomPoint.slice(0, 5).map((element) => typeof element.className === "string" ? element.className : element.tagName),
    };
  });
}

function assertPanelGeometry(state, viewport, failures, label) {
  const panel = state.panel.rect;
  pushIf(failures, !panel, `${label}: chat panel is missing`);
  if (!panel) return;
  if (viewport.width >= 1024) {
    pushIf(failures, !near(panel.width, 672), `${label}: desktop panel width ${panel.width} != 672`);
    pushIf(failures, !near(viewport.width - panel.right, 16), `${label}: desktop right inset ${viewport.width - panel.right} != 16`);
    pushIf(failures, !near(viewport.height - panel.bottom, 64), `${label}: desktop bottom inset ${viewport.height - panel.bottom} != 64`);
    pushIf(failures, panel.height < 297, `${label}: desktop empty panel height ${panel.height} < 297`);
  } else {
    const expectedHeight = viewport.width <= 360 ? 302 : viewport.width <= 639 ? 310 : 290;
    pushIf(failures, !near(panel.x, 0), `${label}: compact panel x ${panel.x} != 0`);
    pushIf(failures, !near(panel.width, state.viewport.visualWidth), `${label}: compact panel width ${panel.width} does not match visual viewport ${state.viewport.visualWidth}`);
    pushIf(failures, !near(panel.bottom, viewport.height), `${label}: compact panel is not bottom aligned`);
    pushIf(failures, panel.height < expectedHeight - 1, `${label}: compact empty panel height ${panel.height} < ${expectedHeight - 1}`);
  }
  pushIf(failures, state.panel.role !== "dialog", `${label}: panel is not a dialog`);
  pushIf(failures, state.panel.id !== "episode-chat-panel", `${label}: aria-controls target id is missing`);
  pushIf(failures, state.viewport.scrollWidth !== state.viewport.clientWidth, `${label}: horizontal overflow ${state.viewport.scrollWidth - state.viewport.clientWidth}px`);
  pushIf(failures, !state.hitClasses.some((value) => value.includes("episode-chat")), `${label}: panel does not own its lower hit target`);
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
  });
  const page = await context.newPage();
  const failures = [];
  const requests = [];
  let scenario = "success";
  let scenarioAttempt = 0;

  await page.exposeBinding("__chatFixtureRequest", async (_, body) => {
    requests.push(body);
    scenarioAttempt += 1;
    if (scenario === "error-retry" && scenarioAttempt === 1) {
      return { error: "temporary provider failure" };
    }
    const result = {
        question: body.question,
        answer: "本集围绕商业权益安排、组织职责与长期执行边界展开。[1]\n\n### 1. 商业安排的背景\n- **争议起点**：新的商业安排改变了收入与职责之间的平衡。[1][2]\n\n### 2. 节目的核心判断\n- **公共职责**：组织不能只追求收入，还要说明长期影响。[2]\n\n---\n\n你是否想了解：\n- 商业安排为什么会引发争议？\n- 节目怎样判断长期执行边界？",
        mode: "ai-grounded-retrieval",
        citations: [{
          episode_id: episode.id,
          episode_title: episode.title,
          podcast_title: "矩阵测试播客",
          start_seconds: 12.5,
          end_seconds: 28,
          text: "当前单集逐字稿证据。",
          speaker: "Speaker 1",
          source_layer: "corrected",
        }, {
          episode_id: episode.id,
          episode_title: episode.title,
          podcast_title: "矩阵测试播客",
          start_seconds: 42,
          end_seconds: 58,
          text: "当前单集的第二条逐字稿证据。",
          speaker: "Speaker 2",
          source_layer: "corrected",
        }],
        ai: { run_id: "matrix-run", provider: "fixture", model: "fixture", api_mode: "responses", reasoning_effort: "default", latency_ms: 180 },
        ai_error: null,
        retrieval: { configured_mode: "v2", active_pipeline: "v2", run_id: "matrix-retrieval", source_count: 1 },
    };
    if (scenario === "stop") result.answer = `${"节目说明收入增长与公共职责之间的关系，需要区分各自的评价标准。[1]\n\n".repeat(18)}${result.answer}`;
    return { result, slow: scenario === "stop" };
  });
  await page.addInitScript(() => {
    const originalFetch = window.fetch;
    window.fetch = async (input, init) => {
      if (new URL(String(input), location.href).pathname !== "/api/ask/stream") return originalFetch(input, init);
      const fixture = await window.__chatFixtureRequest(JSON.parse(init.body));
      if (fixture.error) return new Response(JSON.stringify({ detail: fixture.error }), { status: 503, headers: { "Content-Type": "application/json" } });
      const { result, slow } = fixture;
      const split = slow ? Math.floor(result.answer.length * .75) : result.answer.indexOf("\n\n");
      let timers = [];
      const stream = new ReadableStream({
        start(controller) {
          const emit = (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          emit({ type: "sources", citations: result.citations });
          timers.push(setTimeout(() => emit({ type: "delta", text: result.answer.slice(0, split) }), 240));
          timers.push(setTimeout(() => emit({ type: "delta", text: result.answer.slice(split) }), slow ? 1600 : 850));
          timers.push(setTimeout(() => { emit({ type: "done", result }); controller.close(); }, slow ? 2100 : 1100));
        },
        cancel() { timers.forEach(clearTimeout); timers = []; window.__chatCancelled = (window.__chatCancelled || 0) + 1; },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    };
  });

  try {
    await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(".episode-workspace", { state: "visible" });
    const prePlayTrigger = page.locator(".episode-ask-fab");
    await prePlayTrigger.waitFor({ state: "visible" });
    pushIf(failures, await prePlayTrigger.count() !== 1, `${viewport.name}: Episode AI trigger is missing before playback`);
    const beforePlayback = await readState(page);
    pushIf(failures, beforePlayback.trigger.tag !== "BUTTON", `${viewport.name}: pre-play Episode AI trigger is not a button`);
    pushIf(failures, Boolean(beforePlayback.trigger.href), `${viewport.name}: pre-play Episode AI trigger navigates to ${beforePlayback.trigger.href}`);
    await page.locator(".play-button").click();
    await page.waitForSelector(".global-player", { state: "visible" });
    await page.waitForSelector(".episode-ask-fab", { state: "visible" });

    const closed = await readState(page);
    pushIf(
      failures,
      !beforePlayback.trigger.rect || !closed.trigger.rect
        || !near(beforePlayback.trigger.rect.x, closed.trigger.rect.x)
        || !near(beforePlayback.trigger.rect.y, closed.trigger.rect.y)
        || !near(beforePlayback.trigger.rect.width, closed.trigger.rect.width)
        || !near(beforePlayback.trigger.rect.height, closed.trigger.rect.height),
      `${viewport.name}: Episode AI trigger moved when the player appeared`,
    );
    pushIf(failures, closed.nextDevError, `${viewport.name}: Next development error overlay is active`);
    pushIf(failures, closed.trigger.tag !== "BUTTON", `${viewport.name}: Episode AI trigger is not a button`);
    pushIf(failures, Boolean(closed.trigger.href), `${viewport.name}: Episode AI trigger still navigates to ${closed.trigger.href}`);
    pushIf(failures, closed.trigger.controls !== "episode-chat-panel", `${viewport.name}: trigger aria-controls is incorrect`);

    if (viewport.width >= 1024) {
      const triggerOwnsCenter = await page.locator(".episode-ask-fab").evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit === element || Boolean(hit && element.contains(hit));
      });
      pushIf(failures, !triggerOwnsCenter, `${viewport.name}: Episode AI trigger does not own its center hit target`);
      await page.locator(".episode-ask-fab").hover();
      await page.locator(".episode-ask-fab").dispatchEvent("pointerdown", { button: 0, pointerType: "mouse" });
      const down = await readState(page);
      pushIf(failures, down.trigger.transform !== "none", `${viewport.name}: trigger moves during pointer-down (${down.trigger.transform})`);
      pushIf(failures, Number(down.trigger.opacity) < 0.99, `${viewport.name}: trigger fades during pointer-down`);
      await page.locator(".episode-ask-fab").dispatchEvent("pointerup", { button: 0, pointerType: "mouse" });
    }

    await page.locator(".episode-ask-fab").click();
    const opening = await readState(page);
    pushIf(failures, opening.layerState !== "open", `${viewport.name}: opening state is not open`);
    pushIf(failures, opening.panel.animationDuration !== "0.15s", `${viewport.name}: opening duration is ${opening.panel.animationDuration}`);
    await page.waitForTimeout(180);
    const empty = await readState(page);
    assertPanelGeometry(empty, viewport, failures, `${viewport.name}/empty`);
    pushIf(failures, empty.activeClass !== "episode-chat-composer-shell" && empty.activeClass !== "TEXTAREA", `${viewport.name}: composer did not receive focus (${empty.activeClass})`);
    pushIf(failures, empty.composer.outlineStyle !== "none", `${viewport.name}: focused textarea rendered a square outline (${empty.composer.outlineWidth} ${empty.composer.outlineStyle})`);
    pushIf(failures, empty.composer.outlineOffset !== "0px", `${viewport.name}: focused textarea retained outline offset ${empty.composer.outlineOffset}`);
    pushIf(failures, empty.composer.borderWidth !== "0px" || empty.composer.boxShadow !== "none", `${viewport.name}: focused textarea gained a border or shadow`);
    pushIf(failures, empty.composerShell.borderRadius !== "27px" || !empty.composerShell.backgroundColor || empty.composerShell.backgroundColor === "rgba(0, 0, 0, 0)", `${viewport.name}: outer violet composer capsule was lost`);
    pushIf(failures, viewport.width <= 768 && empty.bodyOverflow !== "hidden", `${viewport.name}: mobile body is not scroll-locked`);

    if (viewport.width >= 1024) {
      await page.mouse.click(220, Math.min(500, viewport.height - 180));
      pushIf(failures, !(await page.locator(".episode-chat-panel").isVisible()), `${viewport.name}: desktop outside click dismissed the panel`);
    }

    const composer = page.locator(".episode-chat-composer-shell textarea");
    await composer.fill("第一行\n第二行\n第三行\n第四行");
    const multiline = await readState(page);
    pushIf(failures, !multiline.composer.rect || multiline.composer.rect.height <= 20, `${viewport.name}: composer did not grow for multiline input`);
    pushIf(failures, multiline.composer.rect?.height > 112.5, `${viewport.name}: composer exceeded 112px cap`);
    await composer.fill("本集讨论了什么？");
    await page.locator(".episode-chat-send").click();
    await page.waitForSelector(".episode-chat-thinking", { state: "visible" });
    const thinking = await readState(page);
    pushIf(failures, !thinking.thinking || thinking.userMessages !== 1, `${viewport.name}: submit did not produce one user message plus Thinking`);
    await page.waitForSelector(".episode-chat-message.is-assistant", { state: "visible" });
    const partial = await page.locator(".episode-chat-answer-copy").first().innerText();
    pushIf(failures, !(await page.locator('.episode-chat-body[aria-busy="true"]').count()) || partial.includes("公共职责"), `${viewport.name}: answer was buffered until completion`);
    await page.waitForSelector('.episode-chat-body[aria-busy="false"]');
    const answered = await readState(page);
    pushIf(failures, answered.assistantMessages !== 1, `${viewport.name}: successful answer is missing`);
    pushIf(failures, requests[0]?.episode_id !== episode.id, `${viewport.name}: request was not scoped to episode ${episode.id}`);
    pushIf(failures, !near(answered.panel.rect?.bottom, empty.panel.rect?.bottom), `${viewport.name}: answered panel lost its bottom anchor`);
    pushIf(failures, answered.panel.rect?.height < empty.panel.rect?.height, `${viewport.name}: answered panel shrank below empty state`);
    const answerSurface = page.locator(".episode-chat-answer-copy").first();
    const answerText = await answerSurface.innerText();
    const citationLabels = await answerSurface.locator(".episode-chat-citation").allTextContents();
    pushIf(failures, await answerSurface.locator("h3").count() !== 2, `${viewport.name}: structured answer headings were not rendered`);
    pushIf(failures, await answerSurface.locator("strong").count() !== 2, `${viewport.name}: structured answer emphasis was not rendered`);
    pushIf(failures, await answerSurface.locator("hr").count() !== 1, `${viewport.name}: structured answer divider was not rendered`);
    pushIf(failures, citationLabels.length !== 3, `${viewport.name}: expected one primary timestamp per point, got ${citationLabels.length}`);
    pushIf(failures, citationLabels.some((label) => label.includes("[")) || answerText.includes("**"), `${viewport.name}: raw Markdown leaked into the rendered answer`);
    pushIf(failures, citationLabels.some((label) => /\d:\d{2}\d:\d{2}/.test(label)), `${viewport.name}: adjacent citations concatenated into one timestamp`);

    if (viewport.name === "desktop-1440") {
      const secondCitation = answerSurface.locator(".episode-chat-citation").filter({ hasText: "0:42" }).first();
      pushIf(failures, await secondCitation.count() !== 1, `${viewport.name}: the 0:42 timestamp pill is missing`);
      if (await secondCitation.count()) {
        const pauseButton = page.locator('.global-player button[aria-label="暂停"], .global-player button[aria-label="Pause"]').first();
        if (await pauseButton.count() && /暂停|Pause/i.test(await pauseButton.getAttribute("aria-label") || "")) await pauseButton.click();
        const beforeLocate = await page.evaluate(() => {
          const audio = document.querySelector("audio");
          return {
            audioTime: audio instanceof HTMLAudioElement ? audio.currentTime : Number.NaN,
            audioPaused: audio instanceof HTMLAudioElement ? audio.paused : true,
          };
        });
        await secondCitation.click();
        await page.waitForFunction(() => new URL(window.location.href).searchParams.get("layout") === "transcript");
        await page.waitForSelector(".workspace-side-panel .sentence-transcript", { state: "visible" });
        await page.waitForSelector(".workspace-side-panel .transcript-visual-block.located", { state: "visible" });
        await page.waitForTimeout(100);
        const jumpState = await page.evaluate(() => {
          const audio = document.querySelector("audio");
          const locatedBlocks = [...document.querySelectorAll(".workspace-side-panel .transcript-visual-block.located")];
          const located = locatedBlocks[0];
          const targetId = located?.getAttribute("data-located-sentence-id") || "";
          const style = located ? getComputedStyle(located) : null;
          const targetPresent = Boolean(located && [...located.querySelectorAll("[data-transcript-id], [data-transcript-translation-id]")].some((node) => (
            node.getAttribute("data-transcript-id") === targetId || node.getAttribute("data-transcript-translation-id") === targetId
          )));
          return {
            layout: new URL(window.location.href).searchParams.get("layout"),
            audioTime: audio instanceof HTMLAudioElement ? audio.currentTime : Number.NaN,
            audioPaused: audio instanceof HTMLAudioElement ? audio.paused : true,
            locatedCount: locatedBlocks.length,
            locatedId: targetId || null,
            targetPresent,
            childLocatedCount: located?.querySelectorAll("[data-transcript-id].located, [data-transcript-translation-id].located").length || 0,
            boxShadow: style?.boxShadow || "",
            outlineStyle: style?.outlineStyle || "",
            textDecorationLine: style?.textDecorationLine || "",
          };
        });
        pushIf(failures, jumpState.layout !== "transcript", `${viewport.name}: timestamp did not open transcript split view`);
        pushIf(failures, jumpState.locatedCount !== 1 || !jumpState.locatedId || !jumpState.targetPresent, `${viewport.name}: timestamp did not locate exactly one containing transcript block: ${JSON.stringify(jumpState)}`);
        pushIf(failures, jumpState.childLocatedCount !== 0, `${viewport.name}: timestamp leaked located state onto a sentence: ${JSON.stringify(jumpState)}`);
        pushIf(failures, jumpState.boxShadow !== "none" || jumpState.outlineStyle !== "none" || jumpState.textDecorationLine !== "none", `${viewport.name}: timestamp rendered a persistent underline or outline: ${JSON.stringify(jumpState)}`);
        pushIf(failures, !jumpState.audioPaused, `${viewport.name}: timestamp locate started playback`);
        pushIf(failures, !near(jumpState.audioTime, beforeLocate.audioTime, 0.35), `${viewport.name}: timestamp locate changed media time from ${beforeLocate.audioTime} to ${jumpState.audioTime}`);
        await page.waitForTimeout(2050);
        const jumpExit = await page.evaluate(() => {
          const audio = document.querySelector("audio");
          return {
            locatedCount: document.querySelectorAll(".workspace-side-panel .transcript-visual-block.located").length,
            childLocatedCount: document.querySelectorAll(".workspace-side-panel [data-transcript-id].located, .workspace-side-panel [data-transcript-translation-id].located").length,
            audioTime: audio instanceof HTMLAudioElement ? audio.currentTime : Number.NaN,
            audioPaused: audio instanceof HTMLAudioElement ? audio.paused : true,
          };
        });
        pushIf(failures, jumpExit.locatedCount !== 0 || jumpExit.childLocatedCount !== 0, `${viewport.name}: timestamp locate feedback did not clear after about two seconds: ${JSON.stringify(jumpExit)}`);
        pushIf(failures, !jumpExit.audioPaused || !near(jumpExit.audioTime, beforeLocate.audioTime, 0.35), `${viewport.name}: locate feedback exit changed paused media state: ${JSON.stringify({ beforeLocate, jumpExit })}`);
      }
    }

    await composer.focus();
    await page.keyboard.press("Tab");
    pushIf(failures, !(await page.locator(".episode-chat-header > button").evaluate((element) => element === document.activeElement)), `${viewport.name}: forward Tab did not wrap to the close control`);
    await page.keyboard.press("Shift+Tab");
    pushIf(failures, !(await composer.evaluate((element) => element === document.activeElement)), `${viewport.name}: reverse Tab did not wrap to the composer`);

    await page.screenshot({ path: join(outputDir, `${viewport.name}-answered.png`), fullPage: false });
    await page.locator(".episode-chat-header > button").click();
    const exiting = await readState(page);
    pushIf(failures, exiting.layerState !== "closed" || exiting.layerAriaHidden !== "true", `${viewport.name}: close did not enter an aria-hidden closed phase`);
    await page.waitForTimeout(180);
    pushIf(failures, await page.locator(".episode-chat-panel").count() !== 0, `${viewport.name}: panel did not unmount after 150ms exit`);
    pushIf(failures, !(await page.locator(".episode-ask-fab").evaluate((element) => element === document.activeElement)), `${viewport.name}: close did not restore trigger focus`);

    await page.locator(".episode-ask-fab").click();
    await page.waitForTimeout(180);
    pushIf(failures, await page.locator(".episode-chat-message.is-assistant").count() !== 1, `${viewport.name}: close/reopen did not preserve conversation`);
    await page.locator(".episode-chat-clear").click();
    await page.waitForSelector(".episode-chat-confirm", { state: "visible" });
    await page.waitForTimeout(20);
    pushIf(failures, !(await page.locator(".episode-chat-confirm button:not(.danger)").evaluate((element) => element === document.activeElement)), `${viewport.name}: clear confirmation did not focus Cancel`);
    await page.keyboard.press("Escape");
    pushIf(failures, await page.locator(".episode-chat-confirm").count() !== 0, `${viewport.name}: Escape did not dismiss only the clear confirmation`);
    pushIf(failures, !(await page.locator(".episode-chat-panel").isVisible()), `${viewport.name}: confirmation Escape closed the chat panel`);
    await page.locator(".episode-chat-clear").click();
    await page.locator(".episode-chat-confirm .danger").click();
    await page.waitForSelector(".episode-chat-welcome", { state: "visible" });

    scenario = "error-retry";
    scenarioAttempt = 0;
    await composer.fill("失败后可以重试吗？");
    await page.locator(".episode-chat-send").click();
    await page.waitForSelector(".episode-chat-error", { state: "visible" });
    const failed = await readState(page);
    pushIf(failures, failed.userMessages !== 1 || !failed.error, `${viewport.name}: error state is incomplete`);
    await page.getByRole("button", { name: /重试|Retry/ }).click();
    await page.waitForSelector(".episode-chat-message.is-assistant", { state: "visible" });
    await page.waitForSelector('.episode-chat-body[aria-busy="false"]');
    const retried = await readState(page);
    pushIf(failures, retried.userMessages !== 1, `${viewport.name}: Retry duplicated the user message`);
    pushIf(failures, requests.at(-1)?.episode_id !== episode.id, `${viewport.name}: Retry lost episode scope`);

    scenario = "stop";
    await composer.fill("请详细解释收入和公共职责之间的关系。");
    await page.locator(".episode-chat-send").click();
    await page.waitForFunction(() => document.querySelectorAll(".episode-chat-message.is-assistant").length === 2);
    await page.locator(".episode-chat-body").evaluate((element) => { element.scrollTop = 0; element.dispatchEvent(new Event("scroll")); });
    await page.waitForTimeout(1450);
    pushIf(failures, await page.locator(".episode-chat-body").evaluate((element) => element.scrollTop) > 2, `${viewport.name}: incoming text dragged the reader away from older messages`);
    const beforeStop = await page.locator(".episode-chat-answer-copy").last().innerText();
    await page.locator(".episode-chat-stop").click();
    await page.waitForTimeout(700);
    pushIf(failures, await page.locator(".episode-chat-answer-copy").last().innerText() !== beforeStop, `${viewport.name}: stopped reply accepted late text`);
    pushIf(failures, !(await page.evaluate(() => window.__chatCancelled > 0)), `${viewport.name}: stop did not cancel the stream reader`);
    scenario = "success";
    await page.getByRole("button", { name: /重试|Retry/ }).click();
    await page.waitForSelector('.episode-chat-body[aria-busy="false"]');
    pushIf(failures, await page.locator(".episode-chat-message.is-user").count() !== 2 || await page.locator(".episode-chat-message.is-assistant").count() !== 2, `${viewport.name}: stopped-answer retry duplicated a conversation turn`);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const reduced = await readState(page);
    pushIf(failures, reduced.panel.animationName !== "none", `${viewport.name}: reduced motion still animates the panel (${reduced.panel.animationName})`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(180);
    pushIf(failures, (await readState(page)).bodyOverflow === "hidden", `${viewport.name}: body scroll lock leaked after close`);

    await page.locator(".episode-ask-fab").click();
    await page.waitForTimeout(180);
    if (viewport.width < 1024) {
      await page.locator(".episode-chat-clear").click();
      await page.locator(".episode-chat-confirm .danger").click();
      await page.locator(".episode-chat-welcome").waitFor({ state: "visible" });
      await page.locator(".episode-chat-backdrop").click({ position: { x: 4, y: 4 } });
      await page.waitForTimeout(180);
      pushIf(failures, await page.locator(".episode-chat-panel").count() !== 0, `${viewport.name}: mobile backdrop did not close the sheet`);
    } else {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(180);
    }

    return {
      viewport,
      episode,
      requests: requests.map((request) => ({ question: request.question, episode_id: request.episode_id, contextCount: request.context?.length || 0 })),
      empty,
      answered,
      failures,
    };
  } catch (error) {
    failures.push(error instanceof Error ? error.stack || error.message : String(error));
    return { viewport, episode, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = await resolveEpisode();
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, episode, viewport));
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
const report = { generatedAt: new Date().toISOString(), baseUrl, episode, results, failures };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

if (failures.length) {
  console.error(`Episode Chat matrix failed with ${failures.length} issue(s).`);
  for (const failure of failures) console.error(`- ${failure}`);
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Episode Chat matrix passed ${results.length}/${viewports.length} viewports.`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
