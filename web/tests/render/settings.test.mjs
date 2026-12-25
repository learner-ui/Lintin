import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("ships Podwise-aligned settings and an honest local-only demo account", async () => {
  const [settingsPage, llmSettings, billing, shell, icons, css, billingCss, rootLayout, settingsLayout, billingLayout] = await Promise.all([
    Promise.all(["page.tsx", "settings-page-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["llm-provider-settings.tsx", "llm-provider-settings-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["page.tsx", "billing-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/billing/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/AppIcon.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/settings-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/billing.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/settings/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/billing/layout.tsx", import.meta.url), "utf8"),
  ]);
  const settings = `${settingsPage}\n${llmSettings}`;

  assert.match(settings, /useSettingsSection/);
  assert.match(settings, /Preferred Content Language/);
  assert.match(settings, /Auto Translation Display/);
  assert.match(settings, /Email Notification/);
  assert.match(settings, /\/api\/ai\/providers/);
  assert.match(settings, /local-only demo identity/);
  assert.match(settings, /pnlab-demo-nickname/);
  assert.match(settings, /Export Destinations/);
  assert.match(settings, /No Connection Required/);
  assert.match(settings, /no third-party authorization was started/);
  assert.doesNotMatch(settings, /oauth\/authorize|\/api\/auth|method="post"[^>]*account/i);
  assert.match(billing, /Current Status/);
  assert.match(billing, /Available Credits/);
  assert.match(billing, /Daily Check-in/);
  assert.match(billing, /Credit History & Ledger/);
  assert.match(billing, /Demo mode does not sign out or remove local data/);
  assert.doesNotMatch(billing, /method="post"|\/api\/billing|card_number|payment_intent|stripe/i);
  assert.match(shell, /role="menuitem"/);
  assert.match(shell, /Demo mode does not sign out/);
  assert.match(icons, /"moon-star": MoonStar/);
  assert.match(css, /grid-template-columns:\s*240px minmax\(0, 880px\)/);
  assert.match(css, /\.settings-theme-options svg \{ width: 16px; height: 16px/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*\.settings-section-nav \{ display: none;/s);
  assert.match(billingCss, /\.billing-status-grid \{ display: grid; grid-template-columns: repeat\(3/);
  assert.match(billingCss, /@media \(max-width: 900px\)[\s\S]*\.billing-status-grid \{ grid-template-columns: repeat\(2/s);
  assert.match(billingCss, /@media \(max-width: 600px\)[\s\S]*\.billing-status-grid,[\s\S]*grid-template-columns: 1fr/s);
  assert.match(billingCss, /\.billing-demo-page \{ padding-bottom: 0; \}/);
  assert.match(billingCss, /@media \(max-width: 600px\)[\s\S]*\.billing-plans-section \{ min-height: 0; \}/s);
  assert.doesNotMatch(billingCss, /@media \(max-width: 600px\)[\s\S]*\.billing-plans-section \{ min-height: 1468px; \}/s);
  assert.doesNotMatch(css, /(^|[\n\r])\s*\.billing-[a-z0-9-]+/);
  assert.doesNotMatch(rootLayout, /settings-(?:alignment|asr|provider|llm)\.css/);
  assert.doesNotMatch(rootLayout, /billing\.css/);
  assert.match(rootLayout, /import "\.\/ui-framework\.css";/);
  assert.match(settingsLayout, /settings-alignment\.css";\s*import "\.\.\/\.\.\/settings-asr\.css";\s*import "\.\.\/\.\.\/settings-provider\.css";\s*import "\.\.\/\.\.\/settings-llm\.css";/);
  assert.match(billingLayout, /import "\.\.\/\.\.\/billing\.css"/);
});

test("ships a five-viewport billing matrix with no billing mutation boundary", async () => {
  const [matrix, labPackage] = await Promise.all([
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/billing-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  for (const viewport of ["phone-320", "phone-390", "tablet-768", "desktop-1024", "desktop-1440"]) {
    assert.match(matrix, new RegExp(viewport));
  }
  assert.match(matrix, /page\.route\("\*\*\/api\/\*\*"/);
  assert.match(matrix, /purchase\/subscription controls are not all disabled/);
  assert.match(matrix, /demo sign-out navigated away/);
  assert.match(matrix, /Billing matrix passed/);
  assert.match(labPackage, /"billing-matrix": "node scripts\/billing-matrix\.mjs"/);
});

test("ships explicit metadata-only public feed management without implicit processing", async () => {
  const [page, manager, css, rootLayout, publicCorpusLayout, apiRouter, matrix, labPackage] = await Promise.all([
    readFile(new URL("../../app/dashboard/public-corpus/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/public-corpus/public-feed-manager.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/public-corpus.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/public-corpus/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../src/podcast_news_lab/search/public_corpus_api.py", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/public-corpus-management-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  assert.match(page, /<PublicFeedManager/);
  assert.match(manager, /useEffect\(\(\) => \{[\s\S]*api<PublicFeedSource\[]>\("\/api\/public-corpus\/feeds"\)[\s\S]*active = false/s);
  assert.match(manager, /api<PublicFeedSource\[]>\("\/api\/public-corpus\/feeds"\)/);
  assert.match(manager, /method: "POST"[\s\S]*source_url: value/s);
  assert.match(manager, /\/feeds\/\$\{source\.id\}\/sync/);
  assert.match(manager, /\/feeds\/sync-due/);
  assert.match(manager, /metadata_limit: 50/);
  assert.doesNotMatch(manager, /processing_jobs|artifacts/);
  assert.doesNotMatch(manager, /\/api\/episodes\/.*(?:audio|process)|\/api\/asr|\/api\/ai/);
  assert.match(manager, /Registered without fetching/);
  assert.match(manager, /Metadata only/);
  assert.match(apiRouter, /processing_policy="metadata_only"/);
  assert.match(apiRouter, /@router\.get\("\/feeds"\)/);
  assert.match(apiRouter, /@router\.post\("\/feeds\/\{source_id\}\/sync"\)/);
  assert.doesNotMatch(rootLayout, /public-corpus\.css/);
  assert.match(publicCorpusLayout, /import "\.\.\/\.\.\/public-corpus\.css"/);
  assert.match(css, /\.public-corpus-page\s*\{[^}]*width:\s*min\(880px, 100%\)/s);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*\.public-corpus-page\s*\{[^}]*width:\s*calc\(100% - 8px\)/s);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(matrix, /Public corpus management matrix passed/);
  assert.match(matrix, /phone-320/);
  assert.match(matrix, /desktop-1440/);
  assert.match(matrix, /forbidden request/);
  assert.match(matrix, /touch target is below 44px/);
  assert.match(matrix, /page\.route\("\*\*\/api\/episodes\*\*"[\s\S]*body: "\[\]"/s);
  assert.match(labPackage, /"public-corpus-management-matrix"/);
});

test("separates LLM and ASR providers with explicit paid-verification boundaries", async () => {
  const [page, developer, llm, asr, paidDialog, css, asrCss, providerCss, llmCss, rootLayout, settingsLayout, matrix, labPackage] = await Promise.all([
    Promise.all(["page.tsx", "settings-page-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["developer-settings.tsx", "developer-settings-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["llm-provider-settings.tsx", "llm-provider-settings-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["asr-provider-settings.tsx", "asr-provider-settings-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/settings/paid-asr-verification-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/settings-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/settings-asr.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/settings-provider.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/settings-llm.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/settings/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/settings-provider-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  assert.match(page, /<DeveloperSettings showPool=\{admin\} \/>/);
  assert.match(developer, /role="tablist"/);
  assert.match(developer, /LLM Providers/);
  assert.match(developer, /ASR Providers/);
  assert.match(developer, /role="tabpanel"/);
  assert.match(llm, /\/api\/ai\/providers/);
  assert.match(llm, /api<AIProvider\[]>\([\s\S]*validateAIProviderSettingsList/);
  assert.match(llm, /api<AIProvider>\([\s\S]*validateAIProviderSettingsResponse/);
  assert.match(llm, /data-provider-preset="cpa-local"/);
  assert.match(llm, /http:\/\/127\.0\.0\.1:8317\/v1/);
  assert.match(llm, /provider_name: "CPA \/ CLIProxyAPI"/);
  assert.match(llm, /api_mode: "chat_completions"/);
  assert.match(llm, /CPA 普通 API Key/);
  assert.match(llm, /\/api\/ai\/models\/preview/);
  assert.match(llm, /const hasUsableApiKey = ai\.has_api_key \|\| Boolean\(apiKey\.trim\(\)\)/);
  assert.match(llm, /const canEnableProvider = hasUsableApiKey && hasSelectedModel/);
  assert.match(llm, /saveSettings\(\{ enable: true \}\)/);
  assert.match(llm, /disabled=\{busy \|\| !canLoadModels\}/);
  assert.match(llm, /disabled=\{busy \|\| !canSetCurrent\}/);
  assert.match(llm, /Fetch models/);
  assert.match(asr, /api<ASRProfile\[]>\([\s\S]*validateASRProviderSettingsList/);
  assert.match(asr, /api<ASRProfile>\([\s\S]*validateASRProviderSettingsResponse/);
  assert.match(asr, /\/credentials/);
  assert.match(asr, /\/probe/);
  assert.match(asr, /\/paid-verification/);
  assert.match(asr, /\/verification-runs/);
  assert.match(asr, /crypto\.randomUUID\(\)/);
  assert.match(asr, /confirm_paid: true/);
  assert.match(asr, /verificationConfirmationIdRef\.current \|\|/);
  assert.match(asr, /verificationInFlightRef\.current/);
  assert.match(asr, /selected\?\.provider_type === "local"/);
  assert.match(asr, /selected\?\.provider_type === "tingwu"/);
  // Tingwu bundle: the shared form collects the four fields; the Web binding maps them to the API names.
  assert.match(asr, /accessKeyId: credentialAccessKeyId, accessKeySecret: credentialAccessKeySecret/);
  assert.match(asr, /appKey: credentialAppKey, ossBucket: credentialOssBucket\.trim\(\)/);
  assert.match(asr, /access_key_id: input\.accessKeyId/);
  assert.match(asr, /access_key_secret: input\.accessKeySecret/);
  assert.match(asr, /app_key: input\.appKey/);
  assert.match(asr, /oss_bucket: input\.ossBucket/);
  assert.match(asr, /Private Beijing OSS bucket/);
  assert.match(asr, /adapter_status === "planned"/);
  assert.match(asr, /ready_credential_count === 0/);
  assert.match(asr, /active_for_tasks: draft\.episodeProcessing \? \["episode_processing"\] : \[\]/);
  assert.match(asr, /Use for episode processing/);
  assert.match(asr, /Saving and switching never reads, downloads, or uploads episode audio/);
  assert.doesNotMatch(asr, /fetch\(/);
  assert.match(paidDialog, /event\.key !== "Escape" \|\| busy/);
  assert.match(paidDialog, /useBackdropDismiss/);
  assert.match(paidDialog, /onClick=\{onCancel\}/);
  assert.match(paidDialog, /onClick=\{onConfirm\}/);
  assert.match(paidDialog, /document\.body\.style\.overflow = "hidden"/);
  assert.match(paidDialog, /document\.body\.style\.overflow = previousOverflow/);
  assert.match(paidDialog, /Exactly one request; no automatic retry or key failover/);
  assert.doesNotMatch(paidDialog, /confirmation_id|confirm_paid|\/api\//);
  assert.match(css, /\.developer-provider-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(2/s);
  assert.match(asrCss, /\.asr-profile-switcher\s*\{[^}]*minmax\(160px, 1fr\)/s);
  assert.match(asrCss, /\.asr-paid-dialog-backdrop\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*190/s);
  assert.match(asrCss, /@media \(max-width:\s*600px\)[\s\S]*\.asr-paid-dialog\s*\{[^}]*width:\s*100%;[^}]*border-radius:\s*10px 10px 0 0/s);
  assert.match(providerCss, /\.settings-reference-layout \.ai-form-grid input,[\s\S]*\.settings-reference-layout \.ai-form-grid select/);
  assert.match(providerCss, /\.settings-reference-layout \.provider-edit-heading\s*\{[^}]*gap:\s*12px/s);
  assert.match(llmCss, /\.settings-reference-layout \.ai-settings-card\s*\{[^}]*gap:\s*18px/s);
  assert.match(llmCss, /\.settings-reference-layout \.provider-switcher > button\s*\{[^}]*min-height:\s*82px/s);
  assert.match(llmCss, /@media \(max-width:\s*600px\)[\s\S]*\.provider-create-actions\s*\{[^}]*width:\s*100%/s);
  assert.doesNotMatch(css, /(^|[\n\r])\s*\.asr-[a-z0-9-]+/);
  assert.doesNotMatch(css, /\.settings-reference-layout \.ai-settings-card|\.provider-create-actions|\.provider-switcher|\.privacy-card/);
  assert.doesNotMatch(css, /\.settings-reference-layout \.ai-form-grid|\.settings-reference-layout \.provider-edit-heading|\.settings-reference-layout \.ai-form-actions/);
  assert.doesNotMatch(rootLayout, /settings-(?:alignment|asr|provider|llm)\.css/);
  assert.match(settingsLayout, /settings-alignment\.css";\s*import "\.\.\/\.\.\/settings-asr\.css";\s*import "\.\.\/\.\.\/settings-provider\.css";\s*import "\.\.\/\.\.\/settings-llm\.css";/);
  assert.match(labPackage, /"settings-provider-matrix": "node scripts\/settings-provider-matrix\.mjs"/);
  assert.match(matrix, /phone-320/);
  assert.match(matrix, /desktop-1440/);
  assert.match(matrix, /ordinary check reached paid verification/);
  assert.match(matrix, /Escape sent a paid request/);
  assert.match(matrix, /Cancel sent a paid request/);
  assert.match(matrix, /assigning episode processing was not exactly one metadata PUT/);
  assert.match(matrix, /assignment PUT omitted episode_processing ownership/);
  assert.match(matrix, /assigning episode processing triggered audio, processing, or paid verification/);
  assert.doesNotMatch(matrix, /getByRole\("button", \{ name: \/确认付费验证|Confirm paid verification/);
});
