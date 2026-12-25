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
const outputDir = join(artifactRoot, `${runStamp}-settings-provider-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 1000 },
];

function pushIf(failures, condition, message) {
  if (condition) failures.push(message);
}

function profile(id, providerType, displayName, options = {}) {
  return {
    id,
    provider_type: providerType,
    display_name: displayName,
    base_url: options.baseUrl ?? "https://provider.example/v1",
    selected_model: options.model ?? "fixture-model",
    enabled: options.enabled ?? false,
    adapter_status: options.adapterStatus ?? "available",
    capabilities: options.capabilities ?? ["transcription", "word_timestamps", "segment_timestamps"],
    active_for_tasks: options.activeForTasks ?? [],
    last_probe_at: options.lastProbeAt ?? null,
    last_probe_status: options.lastProbeStatus ?? null,
    last_probe_message: options.lastProbeMessage ?? null,
    created_at: "2026-08-20T00:00:00+00:00",
    updated_at: "2026-08-20T00:00:00+00:00",
    builtin: true,
    credentials: options.credentials ?? [],
    ready_credential_count: (options.credentials ?? []).filter((item) => item.ready).length,
  };
}

const readyCredential = {
  id: 11,
  profile_id: 1,
  label: "Matrix key",
  enabled: true,
  cooldown_until: null,
  last_error_category: null,
  last_request_outcome: null,
  last_success_at: "2026-08-20T00:00:00+00:00",
  last_selected_at: null,
  created_at: "2026-08-20T00:00:00+00:00",
  updated_at: "2026-08-20T00:00:00+00:00",
  has_api_key: true,
  ready: true,
};

function fixtureProfiles() {
  return [
    profile(1, "elevenlabs", "ElevenLabs", { baseUrl: "https://api.elevenlabs.io/v1", model: "scribe_v2", credentials: [readyCredential] }),
    profile(2, "deepinfra", "DeepInfra", { baseUrl: "https://api.deepinfra.com/v1/inference", model: "Qwen/Qwen3-ASR-1.7B" }),
    profile(3, "assemblyai", "AssemblyAI", { baseUrl: "https://api.assemblyai.com/v2", model: "universal-3-5-pro" }),
    profile(4, "tingwu", "Alibaba Tongyi Tingwu / 通义听悟", { baseUrl: "https://tingwu.cn-beijing.aliyuncs.com", model: "tingwu-offline-2023-09-30", capabilities: ["transcription", "word_timestamps", "segment_timestamps", "speaker_diarization"] }),
    profile(5, "local", "Local ASR", { baseUrl: "", model: "", capabilities: ["transcription", "segment_timestamps"] }),
  ];
}

async function readLayout(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element || getComputedStyle(element).display === "none") return null;
      const value = element.getBoundingClientRect();
      return { x: +value.x.toFixed(2), y: +value.y.toFixed(2), width: +value.width.toFixed(2), height: +value.height.toFixed(2), right: +value.right.toFixed(2), bottom: +value.bottom.toFixed(2) };
    };
    const cards = Array.from(document.querySelectorAll('[role="listbox"][data-state="open"] [role="option"]')).map((element) => {
      const value = element.getBoundingClientRect();
      return { x: +value.x.toFixed(2), y: +value.y.toFixed(2), width: +value.width.toFixed(2), height: +value.height.toFixed(2) };
    });
    return {
      viewport: {
        innerWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: window.visualViewport?.width || innerWidth,
      },
      layout: rect(".settings-reference-layout"),
      nav: rect(".settings-section-nav"),
      content: rect(".settings-section-content"),
      tabs: rect(".developer-provider-tabs"),
      cards,
      cardColumns: new Set(cards.map((card) => card.x)).size,
      paidDialog: rect(".asr-paid-dialog"),
      paidBackdrop: rect(".asr-paid-dialog-backdrop"),
      bodyOverflow: getComputedStyle(document.body).overflow,
      activeElement: document.activeElement?.className || document.activeElement?.tagName || null,
    };
  });
}

async function runViewport(browser, viewport) {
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
  let profiles = fixtureProfiles();
  let llmProviders = [{ id: 90, provider_name: "Fixture LLM", base_url: "https://llm.example/v1", api_mode: "auto", model: "fixture-chat", reasoning_effort: "default", enabled: true, is_active: true, has_api_key: true }];
  let nextLLMProviderId = 91;

  await page.route("**/api/ai/providers**", async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    const providerId = Number(path.match(/\/api\/ai\/providers\/(\d+)/)?.[1]);
    requests.push({ method, path });
    if (method === "GET" && path === "/api/ai/providers") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(llmProviders) });
      return;
    }
    if (method === "DELETE" && providerId) {
      llmProviders = llmProviders.filter(item => item.id !== providerId);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ deleted: true }) });
      return;
    }
    if (method === "POST" && path === "/api/ai/providers") {
      const body = request.postDataJSON();
      const created = {
        id: nextLLMProviderId++,
        provider_name: body.provider_name,
        base_url: body.base_url,
        api_mode: body.api_mode,
        model: body.model,
        reasoning_effort: body.reasoning_effort,
        enabled: body.enabled,
        is_active: false,
        has_api_key: Boolean(body.api_key),
      };
      llmProviders = [...llmProviders, created];
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(created) });
      return;
    }
    if (method === "PUT" && providerId) {
      const body = request.postDataJSON();
      llmProviders = llmProviders.map((item) => item.id === providerId ? {
        ...item,
        provider_name: body.provider_name,
        base_url: body.base_url,
        api_mode: body.api_mode,
        model: body.model,
        reasoning_effort: body.reasoning_effort,
        enabled: body.enabled,
        has_api_key: body.clear_api_key ? false : item.has_api_key || Boolean(body.api_key),
      } : item);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(llmProviders.find((item) => item.id === providerId)) });
      return;
    }
    if (method === "POST" && providerId && path.endsWith("/activate")) {
      const target = llmProviders.find((item) => item.id === providerId);
      if (!target?.enabled || !target.model || !target.has_api_key) {
        await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ detail: "Provider is not ready to activate" }) });
        return;
      }
      llmProviders = llmProviders.map((item) => ({ ...item, is_active: item.id === providerId }));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(llmProviders.find((item) => item.id === providerId)) });
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: `Unhandled LLM matrix route ${method} ${path}` }) });
  });
  await page.route("**/api/ai/models**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    requests.push({ method: request.method(), path });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ models: ["cpa-model-a", "cpa-model-b"], provider: "CPA / CLIProxyAPI", base_url: "http://127.0.0.1:8317/v1" }) });
  });
  await page.route("**/api/ai/test?*", async route => {
    requests.push({ method: route.request().method(), path: "/api/ai/test" });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "播客是一种音频节目。", status: "SUCCEEDED", run_id: "fixture" }) });
  });
  await page.route("**/api/asr/providers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    const body = request.postData() ? request.postDataJSON() : null;
    requests.push({ method, path, body });
    const profileId = Number(path.match(/\/api\/asr\/providers\/(\d+)/)?.[1]);
    if (method === "GET" && path.endsWith("/verification-runs")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([{ id: "matrix-run", attempt: 1, status: "SUCCEEDED", created_at: "2026-08-20T00:00:00+00:00", finished_at: "2026-08-20T00:00:02+00:00", latency_ms: 1800, requested_language: "zh", detected_language: "zho", provider_request_id_hint: "…fixture", request_outcome: "accepted", safe_to_failover: false, speaker_count: 1, word_count: 12, segment_count: 1 }]) });
      return;
    }
    if (method === "POST" && path.endsWith("/probe")) {
      profiles = profiles.map((item) => item.id === profileId ? { ...item, last_probe_at: "2026-08-20T01:00:00+00:00", last_probe_status: "CONFIGURED_UNVERIFIED", last_probe_message: "Configuration is saved. No network request or audio upload was performed." } : item);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "CONFIGURED_UNVERIFIED", message: "Configuration is saved. No network request or audio upload was performed.", network_request_performed: false, audio_uploaded: false, paid_verification_required: true }) });
      return;
    }
    if (method === "GET" && path === "/api/asr/providers") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(profiles) });
      return;
    }
    if (method === "PUT" && profileId && path === `/api/asr/providers/${profileId}`) {
      const activeForTasks = body.active_for_tasks || [];
      profiles = profiles.map((item) => ({
        ...item,
        active_for_tasks: item.id === profileId
          ? activeForTasks
          : item.active_for_tasks.filter((task) => !activeForTasks.includes(task)),
        ...(item.id === profileId ? {
          display_name: body.display_name,
          base_url: body.base_url,
          selected_model: body.selected_model,
          enabled: body.enabled,
        } : {}),
      }));
      const updated = profiles.find((item) => item.id === profileId);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(updated) });
      return;
    }
    if (path.endsWith("/paid-verification")) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "Matrix must never confirm a paid request." }) });
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: `Unhandled matrix route ${method} ${path}` }) });
  });

  try {
    await page.goto(new URL("/dashboard/settings?section=developer&provider=asr", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(".asr-provider-settings", { state: "visible" });
    await page.getByRole("combobox", { name: /选择转录服务|Choose transcription service/ }).click();
    const serviceMenu = page.getByRole("listbox", { name: /选择转录服务|Choose transcription service/ });
    await serviceMenu.waitFor();
    await serviceMenu.evaluate(async e => { await Promise.all(e.getAnimations().map(a => a.finished.catch(() => {}))); });
    const menuRect = await serviceMenu.boundingBox();
    pushIf(failures, !menuRect || menuRect.x < 0 || menuRect.x + menuRect.width > viewport.width || menuRect.y < 0 || menuRect.y + menuRect.height > viewport.height, `${viewport.name}: custom service menu escapes viewport`);
    const initial = await readLayout(page);
    await page.keyboard.press("Escape");
    await serviceMenu.waitFor({ state: "hidden" });
    const serviceTrigger = page.getByRole("combobox", { name: /选择转录服务|Choose transcription service/ });
    await serviceTrigger.focus();
    await page.keyboard.press("ArrowDown");
    await serviceMenu.getByRole("option").first().waitFor();
    await page.keyboard.press("End");
    await page.keyboard.press("Escape");
    pushIf(failures, !(await serviceTrigger.evaluate(e => e === document.activeElement)), `${viewport.name}: select Escape did not restore focus`);
    pushIf(failures, initial.viewport.scrollWidth !== initial.viewport.clientWidth, `${viewport.name}: horizontal overflow on ASR tab`);
    pushIf(failures, initial.cards.length !== 5, `${viewport.name}: expected five built-in ASR profiles, got ${initial.cards.length}`);
    pushIf(failures, requests.some((request) => request.method !== "GET"), `${viewport.name}: page load performed a mutation`);
    if (viewport.width >= 1024) {
      pushIf(failures, !initial.nav || Math.abs(initial.nav.width - 240) > 1, `${viewport.name}: settings nav is not 240px`);
      pushIf(failures, !initial.content || initial.content.width > 881, `${viewport.name}: content exceeds 880px`);
    } else {
      pushIf(failures, Boolean(initial.nav), `${viewport.name}: compact settings nav is visible`);
    }
    const picker = await page.locator(".asr-provider-overview [role=combobox]").boundingBox();
    pushIf(failures, !picker || picker.width > viewport.width - 32, `${viewport.name}: service picker overflows`);

    const enableSwitch = page.locator(".asr-profile-editor .enable-switch input").nth(0);
    const taskSwitch = page.locator(".asr-profile-editor .enable-switch input").nth(1);
    pushIf(failures, await page.locator(".asr-profile-editor .enable-switch input").count() !== 2, `${viewport.name}: ASR enable/task controls are incomplete`);
    pushIf(failures, !(await taskSwitch.isDisabled()), `${viewport.name}: disabled ASR can be assigned to episode processing`);
    await enableSwitch.check();
    pushIf(failures, await taskSwitch.isDisabled(), `${viewport.name}: ready enabled ASR cannot be assigned to episode processing`);
    await taskSwitch.check();
    const writesBeforeAssignment = requests.filter((request) => request.method !== "GET").length;
    await page.getByRole("button", { name: /保存 ASR 档案|Save ASR profile/ }).click();
    await page.getByRole("status").filter({ hasText: /ASR 档案已保存|ASR profile saved/ }).waitFor({ state: "visible" });
    const assignmentWrites = requests.filter((request) => request.method !== "GET").slice(writesBeforeAssignment);
    pushIf(failures, assignmentWrites.length !== 1 || assignmentWrites[0]?.method !== "PUT", `${viewport.name}: assigning episode processing was not exactly one metadata PUT`);
    pushIf(failures, assignmentWrites[0]?.body?.active_for_tasks?.[0] !== "episode_processing", `${viewport.name}: assignment PUT omitted episode_processing ownership`);
    pushIf(failures, requests.some((request) => /\/audio$|\/process$|paid-verification/.test(request.path)), `${viewport.name}: assigning episode processing triggered audio, processing, or paid verification`);

    const postCountBeforeProbe = requests.filter((request) => request.method === "POST").length;
    await page.getByRole("button", { name: /检查.*配置|Check saved configuration/ }).click();
    await page.waitForSelector(".asr-last-probe");
    const postsAfterProbe = requests.filter((request) => request.method === "POST");
    pushIf(failures, postsAfterProbe.length !== postCountBeforeProbe + 1 || !postsAfterProbe.at(-1)?.path.endsWith("/probe"), `${viewport.name}: ordinary check was not exactly one probe request`);
    pushIf(failures, requests.some((request) => request.path.endsWith("/paid-verification")), `${viewport.name}: ordinary check reached paid verification`);

    const trigger = page.locator(".asr-paid-trigger");
    pushIf(failures, await trigger.isDisabled(), `${viewport.name}: paid trigger is disabled despite a ready fixture key`);
    await trigger.click();
    await page.waitForSelector(".asr-paid-dialog");
    const open = await readLayout(page);
    pushIf(failures, !open.paidDialog || !open.paidBackdrop, `${viewport.name}: paid confirmation dialog did not open`);
    pushIf(failures, open.bodyOverflow !== "hidden", `${viewport.name}: paid confirmation did not lock background scroll`);
    pushIf(failures, requests.some((request) => request.path.endsWith("/paid-verification")), `${viewport.name}: opening dialog sent a paid request`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-paid-dialog.png`), fullPage: true });
    await page.keyboard.press("Escape");
    await page.waitForSelector(".asr-paid-dialog", { state: "detached" });
    pushIf(failures, await page.evaluate(() => !document.activeElement?.classList.contains("asr-paid-trigger")), `${viewport.name}: Escape did not restore focus to the paid trigger`);
    pushIf(failures, requests.some((request) => request.path.endsWith("/paid-verification")), `${viewport.name}: Escape sent a paid request`);

    await trigger.click();
    await page.getByRole("button", { name: /^取消$|^Cancel$/ }).click();
    await page.waitForSelector(".asr-paid-dialog", { state: "detached" });
    pushIf(failures, await page.evaluate(() => !document.activeElement?.classList.contains("asr-paid-trigger")), `${viewport.name}: Cancel did not restore focus to the paid trigger`);
    pushIf(failures, requests.some((request) => request.path.endsWith("/paid-verification")), `${viewport.name}: Cancel sent a paid request`);

    await trigger.click();
    await page.locator(".asr-paid-dialog-backdrop").dispatchEvent("pointerdown", { pointerType: viewport.width <= 768 ? "touch" : "mouse" });
    await page.waitForSelector(".asr-paid-dialog", { state: "detached" });
    pushIf(failures, await page.evaluate(() => !document.activeElement?.classList.contains("asr-paid-trigger")), `${viewport.name}: backdrop dismissal did not restore focus to the paid trigger`);
    pushIf(failures, requests.some((request) => request.path.endsWith("/paid-verification")), `${viewport.name}: backdrop dismissal sent a paid request`);

    const writesBeforeTingwu = requests.filter((request) => request.method !== "GET").length;
    await page.getByRole("combobox", { name: /选择转录服务|Choose transcription service/ }).click();
    await page.getByRole("option", { name: /通义听悟/ }).click();
    pushIf(failures, !(await page.locator(".asr-profile-grid .wide-field input").isDisabled()), `${viewport.name}: Tingwu endpoint is editable`);
    pushIf(failures, !(await page.locator(".asr-profile-grid label").nth(3).locator("input").isDisabled()), `${viewport.name}: Tingwu API model label is editable`);
    pushIf(failures, await page.locator(".asr-add-credential input").count() !== 5, `${viewport.name}: Tingwu credential bundle fields are incomplete`);
    for (const label of ["AccessKey ID", "AccessKey Secret", "Tingwu AppKey"]) {
      pushIf(failures, await page.getByLabel(label).count() !== 1, `${viewport.name}: Tingwu field ${label} is missing`);
    }
    pushIf(failures, await page.locator('.asr-add-credential input[placeholder="example-private-bucket"]').count() !== 1, `${viewport.name}: Tingwu private OSS bucket field is missing`);
    pushIf(failures, !(await page.locator(".asr-paid-trigger").isDisabled()), `${viewport.name}: Tingwu paid trigger is enabled without a complete credential bundle`);
    pushIf(failures, requests.filter((request) => request.method !== "GET").length !== writesBeforeTingwu, `${viewport.name}: opening Tingwu credentials performed a mutation`);

    await page.getByRole("combobox", { name: /选择转录服务|Choose transcription service/ }).click();
    await page.getByRole("option", { name: /Local ASR/ }).click();
    pushIf(failures, await page.locator(".asr-local-boundary").count() !== 1, `${viewport.name}: local ASR boundary is missing`);
    pushIf(failures, await page.locator(".asr-credential-panel").count() !== 0, `${viewport.name}: local ASR exposes cloud credentials`);
    pushIf(failures, await page.locator(".asr-verification-panel").count() !== 0, `${viewport.name}: local ASR exposes paid verification`);

    await page.locator("#developer-tab-llm").click();
    await page.waitForSelector("#developer-panel-llm");
    const writesBeforeCPAPreset = requests.filter((request) => request.method !== "GET").length;
    await page.locator(".developer-add-service summary").click();
    await page.locator('[data-provider-preset="cpa-local"]').click();
    pushIf(failures, await page.getByLabel(/服务名称|Provider name/).inputValue() !== "CPA / CLIProxyAPI", `${viewport.name}: CPA preset did not set the provider name`);
    pushIf(failures, await page.getByLabel(/接口地址|API base URL/).inputValue() !== "http://127.0.0.1:8317/v1", `${viewport.name}: CPA preset did not set the local /v1 base URL`);
    await page.locator(".developer-disclosure summary").filter({ hasText: /高级设置|Advanced settings/ }).click();
    pushIf(failures, (await page.getByRole("combobox", { name: /接口模式|API mode/ }).innerText()) !== "Chat Completions", `${viewport.name}: CPA preset did not select Chat Completions`);
    pushIf(failures, await page.getByLabel(/CPA 普通 API Key|CPA proxy API key/).count() !== 1, `${viewport.name}: CPA ordinary-key boundary is missing`);
    pushIf(failures, requests.filter((request) => request.method !== "GET").length !== writesBeforeCPAPreset, `${viewport.name}: selecting the CPA preset performed a mutation`);
    const llmForm = page.locator(".ai-settings-card");
    const enableLLM = llmForm.getByRole("button", { name: /^启用$|^Enable$/ });
    const loadModelsButton = llmForm.getByRole("button", { name: /拉取模型|Fetch models/ });
    pushIf(failures, await enableLLM.count() !== 0, `${viewport.name}: unsaved draft exposes activation`);
    pushIf(failures, !(await loadModelsButton.isDisabled()), `${viewport.name}: CPA model discovery is enabled before a key is entered`);
    await page.getByLabel(/CPA 普通 API Key|CPA proxy API key/).fill("matrix-cpa-key");
    pushIf(failures, await loadModelsButton.isDisabled(), `${viewport.name}: CPA model discovery stayed disabled after entering a key`);
    const modelWritesBefore = requests.filter((request) => request.path === "/api/ai/models/preview").length;
    await loadModelsButton.click();
    await page.getByRole("status").filter({ hasText: /读取到 2 个模型|Found 2 models/ }).waitFor({ state: "visible" });
    pushIf(failures, requests.filter((request) => request.path === "/api/ai/models/preview").length !== modelWritesBefore + 1, `${viewport.name}: CPA model discovery did not call /api/ai/models exactly once`);
    pushIf(failures, await page.getByLabel(/手动输入模型|Enter model manually/).inputValue() !== "", `${viewport.name}: CPA model discovery auto-selected a model`);
    pushIf(failures, llmProviders.length !== 1, `${viewport.name}: fetching models saved a draft`);
    await page.getByRole("combobox", { name: /选择已读取的模型|Choose a loaded model/ }).click();
    await page.getByRole("option", { name: "cpa-model-b", exact: true }).click();

    await llmForm.getByRole("button", { name: /^保存档案$|^Save profile$/ }).click();
    await page.getByRole("status").filter({ hasText: /模型配置已保存|AI provider profile saved/ }).waitFor({ state: "visible" });
    const currentButton = llmForm.getByRole("button", { name: /^启用$|^Enable$/ });
    pushIf(failures, await currentButton.isDisabled(), `${viewport.name}: selected enabled CPA cannot be set as current`);
    await currentButton.click();
    await page.getByRole("status").filter({ hasText: /已切换到 cpa-model-b|Switched to cpa-model-b/ }).waitFor({ state: "visible" });
    const activeCPA = llmProviders.find((item) => item.provider_name === "CPA / CLIProxyAPI");
    pushIf(failures, !activeCPA?.is_active || !activeCPA.enabled || activeCPA.model !== "cpa-model-b" || !activeCPA.has_api_key, `${viewport.name}: CPA key/model/enable/activate flow did not persist`);
    pushIf(failures, requests.some((request) => request.path === "/api/ai/test" || request.path.startsWith("/v1/")), `${viewport.name}: CPA configuration triggered generation or a browser-direct provider request`);
    const cpaLayout = await readLayout(page);
    pushIf(failures, cpaLayout.viewport.scrollWidth !== cpaLayout.viewport.clientWidth, `${viewport.name}: CPA preset caused horizontal overflow`);
    const llmLayout = await llmForm.evaluate((form) => {
      const box = (selector) => {
        const { x, y, width, height } = form.querySelector(selector).getBoundingClientRect();
        return { x, y, width, height };
      };
      return {
        name: box(".developer-name-field"),
        url: box(".developer-url-field"),
        key: box(".developer-key-field"),
        model: box(".developer-model-field"),
        status: box(".developer-name-heading .developer-active-status"),
        actions: [...form.querySelectorAll(".developer-secondary-actions > button")].map((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return { x, y, width, height };
        }),
        duplicateHeading: Boolean(form.querySelector(".provider-edit-heading")),
      };
    });
    pushIf(failures, llmLayout.duplicateHeading, `${viewport.name}: redundant profile heading is still visible`);
    pushIf(failures, llmLayout.status.y < llmLayout.name.y || llmLayout.status.y > llmLayout.name.y + 24, `${viewport.name}: status is not alongside the name label`);
    pushIf(failures, llmLayout.actions.length !== 2 || Math.abs(llmLayout.actions[0].width - llmLayout.actions[1].width) > 1 || llmLayout.actions[0].y !== llmLayout.actions[1].y, `${viewport.name}: test and delete actions are not symmetric`);
    if (viewport.width <= 600) {
      pushIf(failures, !(llmLayout.url.y < llmLayout.key.y && llmLayout.key.y < llmLayout.model.y), `${viewport.name}: key is not between URL and model`);
    } else {
      pushIf(failures, Math.abs(llmLayout.key.x - llmLayout.url.x) > 1 || llmLayout.key.y <= llmLayout.url.y, `${viewport.name}: key is not below URL in the desktop column`);
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-cpa-model-selected.png`), fullPage: true });
    await llmForm.getByRole("combobox", { name: /选择模型服务|Choose model service/ }).click();
    await page.getByRole("option", { name: /Fixture LLM/ }).click();
    await llmForm.getByRole("button", { name: /^测试$|^Test$/ }).click();
    await page.getByRole("status").filter({ hasText: /音频节目/ }).waitFor();
    pushIf(failures, requests.filter(request => request.path === "/api/ai/test").length !== 1, `${viewport.name}: explicit test did not send exactly one request`);
    const deleteButton = llmForm.getByRole("button", { name: /^删除服务$|^Delete service$/ });
    await deleteButton.click();
    await page.getByRole("dialog").getByRole("button", { name: /取消|Cancel/ }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    pushIf(failures, requests.some(request => request.method === "DELETE"), `${viewport.name}: cancel deleted a service`);
    await deleteButton.click();
    await page.getByRole("dialog").getByRole("button", { name: /^删除$|^Delete$/ }).click();
    await page.getByRole("status").filter({ hasText: /服务已删除|Service deleted/ }).waitFor();
    pushIf(failures, requests.filter(request => request.method === "DELETE").length !== 1 || llmProviders.some(item => item.id === 90), `${viewport.name}: delete did not remove only the selected service`);
    const postsBeforeReturnToASR = requests.filter((request) => request.method === "POST").length;
    await page.locator("#developer-tab-asr").click();
    await page.waitForSelector("#developer-panel-asr");
    pushIf(failures, requests.filter((request) => request.method === "POST").length !== postsBeforeReturnToASR, `${viewport.name}: tab switching performed a mutation`);

    await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: true });
    return { viewport, failures, requests, initial, dialog: open };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const response = await fetch(new URL("/dashboard/settings", baseUrl));
if (!response.ok) throw new Error(`Settings preflight returned HTTP ${response.status}.`);
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
} finally {
  await browser.close();
}
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  passed: results.every((result) => result.failures.length === 0),
  results,
};
writeFileSync(join(outputDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ outputDir, passed: report.passed, failures: results.flatMap((result) => result.failures) }, null, 2));
if (!report.passed) process.exitCode = 1;
