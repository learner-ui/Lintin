import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
const output = resolve("artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-ask-journey`);
mkdirSync(output, { recursive: true });

const question = "如何整理播客中的学习方法？";
const citations = Array.from({ length: 9 }, (_, index) => ({
  episode_id: index + 1,
  episode_title: `第${index + 1}集：学习与实践的方法`,
  podcast_title: "测试播客",
  podcast_image_url: `${base}/og.png`,
  start_seconds: 42 + index * 15,
  text: "学习一个主题时，先建立概念，再用一个小项目反复实践。具体例子能帮助检验理解。",
}));
const answer = "**可检索的建议**：[1]\n\n- 从一个小项目开始 [2, 3]\n- 定期回顾笔记。\n\n<script>window.__unsafe=true</script>";
const runId = "ask-journey-fixture";
const run = {
  id: runId,
  task: "ask",
  question,
  provider_name: "Fixture",
  model: "test-model",
  status: "SUCCEEDED",
  started_at: "2026-09-20T12:00:00Z",
  latency_ms: 650,
  api_mode: "chat_completions",
  reasoning_effort: "none",
  prompt_version: "fixture",
  citations,
  output: answer,
  usage: {},
};
const result = {
  question,
  answer,
  citations,
  mode: "ai-grounded-retrieval",
  ai: { run_id: runId, provider: "Fixture", model: "test-model", api_mode: "chat_completions", reasoning_effort: "none", latency_ms: 650 },
};
const viewports = [[320, 720], [390, 844], [768, 900], [1024, 900], [1440, 900]];
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const results = [];

try {
  for (const [width, height] of viewports) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width <= 768, hasTouch: width <= 768 });
    const page = await context.newPage();
    let posts = 0;
    let failNext = false;
    const unexpected = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/") && request.method() !== "GET" && !request.url().endsWith("/api/ask")) unexpected.push(request.url());
    });
    await page.route('**/api/**', route => {
      if (route.request().method() !== 'GET') return route.abort();
      return route.continue();
    });
    await page.route('**/api/player/history**', route => route.fulfill({status:200,contentType:'application/json',body:'[]'}));
    await page.route("**/api/ai/providers", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([
      { id: 7, provider_name: "Fixture", model: "test-model", enabled: true, is_active: true, has_api_key: true },
    ]) }));
    await page.route("**/api/ask", async route => {
      posts++;
      const shouldFail = failNext;
      failNext = false;
      await new Promise(resolveDelay => setTimeout(resolveDelay, 1800));
      if (shouldFail) { await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({detail:"暂时不可用"}) }); return; }
      try {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(result) });
      } catch {
        // Stop intentionally aborts the final in-flight request.
      }
    });
    await page.route("**/api/ai/runs?limit=100", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([run]) }));
    await page.route(`**/api/ai/runs/${runId}`, route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(run) }));
    await page.route("**/api/episodes/*", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ episode: { podcast_image_url: `${base}/og.png` } }) }));

    await page.goto(`${base}/dashboard/ask`);
    const input = page.getByRole("textbox", { name: /提出一个问题|Ask a question/ });
    const ask = page.getByRole("button", { name: /提问|Ask/, exact: true });
    assert.equal(await ask.isDisabled(), true);
    await input.fill(question);
    assert.equal(await ask.isDisabled(), false);
    await input.press("Enter");
    await page.waitForURL(url => url.pathname === "/dashboard/ask/q" && url.searchParams.get("q") === question);
    await page.getByRole("status", { name: /正在查找来源|Finding sources/ }).waitFor();
    await page.waitForTimeout(180);
    const loadingTitle = await page.locator('.ask-query-loading h1').boundingBox();
    assert.equal(await page.locator('.ask-query-loading i').count(), 4);
    assert.equal(await page.locator('.ask-query-loading .ask-answer-source-card').count(), 0);
    const pulse = await page.locator('.ask-query-loading i').first().evaluate(e => getComputedStyle(e).animationDuration);
    assert.equal(pulse, '2s');
    await page.screenshot({ path: join(output, `${width}-loading.png`) });
    await page.locator(".ask-answer-document:not(.ask-query-loading)").waitFor();
    assert.equal(posts, 1, "one explicit question must cause exactly one POST");
    const finalTitle = await page.locator('.ask-answer-document h1').boundingBox();
    assert.equal(finalTitle.y, loadingTitle.y, 'question must not jump when the result arrives');
    const metrics = await page.locator('.ask-answer-source-grid').evaluate(e => ({height:e.getBoundingClientRect().height, gap:getComputedStyle(e).gap}));
    assert.equal(metrics.height, 392);
    assert.equal(metrics.gap, '8px');
    assert.equal(await page.locator('.ask-answer-document-copy').evaluate(e => getComputedStyle(e).fontSize), '16px');
    assert.equal(await page.locator(".ask-answer-document-copy strong").first().innerText(), "可检索的建议");
    assert.equal(await page.locator(".ask-answer-document-copy script").count(), 0, "raw model HTML must remain inert");
    assert.ok(await page.getByRole("button", { name: "打开来源 1" }).count() > 0);
    assert.equal(await page.locator(".ask-answer-source-card:not([inert])").count(), width < 640 ? 4 : 8);
    const firstCard = page.locator(".ask-answer-source-card").first();
    await firstCard.click();
    const dialog = page.locator(".ask-source-dialog");
    await dialog.waitFor();
    await page.waitForTimeout(width < 640 ? 520 : 230);
    const dialogState = await dialog.evaluate(e => {
      const rect = e.getBoundingClientRect();
      const copy = e.querySelector(".ask-source-excerpt p");
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, clamp: getComputedStyle(copy).webkitLineClamp };
    });
    assert.equal(dialogState.clamp, "10");
    if (width < 640) {
      assert.equal(dialogState.x, 0);
      assert.equal(dialogState.width, width);
      const viewportBottom = await page.evaluate(() => visualViewport.offsetTop + visualViewport.height);
      assert.equal(Math.round(dialogState.y + dialogState.height), Math.round(viewportBottom));
    } else {
      assert.ok(dialogState.width <= 512 && dialogState.width >= Math.min(480, width - 32));
      assert.ok(Math.abs(dialogState.x + dialogState.width / 2 - width / 2) < 2);
    }
    assert.equal(await dialog.getByRole("button", { name: /立即播放|Play Now/ }).count(), 1);
    await page.screenshot({ path: join(output, `${width}-source.png`) });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await firstCard.evaluate(e => document.activeElement === e), true, "dialog close must restore source focus");
    await firstCard.click();
    await dialog.waitFor();
    await page.mouse.click(width / 2, 20);
    await dialog.waitFor({ state: "detached" });

    await page.getByRole("button", { name: /显示更多|Show more/ }).click();
    assert.equal(await page.locator(".ask-answer-source-card:not([inert])").count(), 9);
    assert.equal(await page.getByRole("button", { name: /显示更多|Show more/ }).count(), 0);
    assert.equal(await page.locator('.ask-answer-source-card[inert]').count(), 0, 'expanded sources must all become interactive');
    await page.locator('.ask-answer-source-card').nth(8).click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    await page.waitForFunction(() => document.activeElement === document.querySelectorAll('.ask-answer-source-card')[8]);
    await page.setViewportSize({width: width < 640 ? 768 : 390, height});
    assert.equal(await page.locator('.ask-answer-source-card[inert]').count(), 0, 'resize must preserve expanded state');
    await page.setViewportSize({width, height});

    await page.screenshot({ path: join(output, `${width}-answer.png`) });
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForFunction(() => window.scrollY > 60);
    await page.waitForFunction(() => document.querySelector(".dashboard-go-top")?.classList.contains("is-visible"));
    assert.equal(await page.locator(".dashboard-topbar-context.is-visible").count(), 1);
    await page.getByRole("button", { name: /回到顶部|Go top/ }).click();
    await page.waitForFunction(() => window.scrollY < 2);
    await page.reload();
    await page.locator(".ask-answer-document:not(.ask-query-loading)").waitFor();
    assert.equal(posts, 1, "reload must replay the run without another Ask POST");
    await page.getByRole('link', {name:/提问|Ask/, exact:true}).last().evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.getByRole('link', {name:/提问|Ask/, exact:true}).last().click();
    await page.waitForURL(url => url.pathname === '/dashboard/ask');
    await page.goBack();
    await page.locator('.ask-answer-document:not(.ask-query-loading)').waitFor();
    assert.equal(posts, 1, 'browser Back must not submit again');

    await page.getByRole("link", { name: /历史|History/ }).last().scrollIntoViewIfNeeded();
    await page.getByRole("link", { name: /历史|History/ }).last().click();
    await page.waitForURL(url => url.pathname === "/dashboard/ask/history");
    await page.getByRole("link", { name: new RegExp(question) }).click();
    await page.waitForURL(url => url.pathname === `/dashboard/answer/${runId}`);
    await page.locator(".ask-answer-document:not(.ask-query-loading)").waitFor();
    assert.equal(posts, 1, "history opening must not regenerate the answer");
    assert.equal(await page.locator(".ask-answer-related button").count(), 3);
    await page.locator(".ask-answer-related button").first().click();
    await page.waitForURL(url => url.pathname === "/dashboard/ask/q");
    await page.locator(".ask-answer-document:not(.ask-query-loading)").waitFor();
    assert.equal(posts, 2, "related question must submit exactly once after a click");
    await page.getByRole("link", { name: /提问|Ask/, exact: true }).last().evaluate((element) => element.scrollIntoView({block: 'center'}));
    await page.getByRole("link", { name: /提问|Ask/, exact: true }).last().click();
    await page.waitForURL(url => url.pathname === "/dashboard/ask");
    await page.goto(`${base}/dashboard/ask/q?q=${encodeURIComponent("尚未提问的问题")}`);
    await page.locator(".ask-query-error").waitFor();
    assert.equal(posts, 2, "direct unsaved question must not auto-submit");
    await page.getByRole("button", { name: /重试|Retry/ }).click();
    await page.locator(".ask-answer-document:not(.ask-query-loading)").waitFor();
    assert.equal(posts, 3, "a deliberate retry submits once");
    await page.getByRole("link", { name: /提问|Ask/, exact: true }).last().click();
    await page.getByRole("textbox", { name: /提出一个问题|Ask a question/ }).fill("取消的问题");
    await page.getByRole("button", { name: /提问|Ask/, exact: true }).click();
    await page.waitForURL(url => url.pathname === "/dashboard/ask/q");
    await page.locator(".ask-query-stop").click();
    await page.waitForURL(url => url.pathname === "/dashboard/ask");
    await page.waitForTimeout(850);
    assert.equal(await page.locator(".ask-answer-document").count(), 0);
    assert.equal(posts, 4, "stop cancels one explicit in-flight question");
    // Exercise the suggested-question entry and a real HTTP failure, without a provider call.
    await page.goto(`${base}/dashboard/ask`);
    failNext = true;
    const suggestion = page.locator('.ask-suggestion-list button').first();
    const suggestedText = await suggestion.innerText();
    await suggestion.dblclick();
    await page.locator('.ask-query-error').waitFor();
    assert.equal(posts, 5, 'double activation must submit only once');
    await page.getByRole('button', {name:/重试|Retry/}).click();
    await page.locator('.ask-answer-document:not(.ask-query-loading)').waitFor();
    assert.equal(posts, 6);
    assert.equal(await page.locator('.ask-answer-document h1').innerText(), suggestedText);
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('.ask-answer-document').evaluate(e => getComputedStyle(e).animationName), 'none');
    assert.deepEqual(unexpected, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    results.push({ width, passed: true, posts, dialog: dialogState });
    await context.close();
  }
} finally {
  await browser.close();
}
writeFileSync(join(output, "report.json"), JSON.stringify({ results }, null, 2));
console.log(JSON.stringify({ output, passed: results.length }));
