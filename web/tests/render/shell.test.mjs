import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import {
  readGlobalStyles,
  readPodwiseStyles,
  readStyleManifest,
} from "../support/source-contract.mjs";
import { planStickyThresholdProbe } from "../../../experiments/ui-reference-lab/scripts/scroll-chrome-threshold.mjs";

const projectRoot = new URL("../../", import.meta.url);

test("ships product metadata without starter dependencies", async () => {
  const [layout, packageJson, apiClient, nextConfig] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../package.json", import.meta.url), "utf8"),
    readFile(new URL("../../lib/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../../next.config.ts", import.meta.url), "utf8"),
  ]);

  assert.match(layout, /聆听 · 本地播客知识库/);
  assert.match(layout, /lang="zh-CN"/);
  assert.doesNotMatch(layout, /codex-preview|Starter Project/);
  assert.match(packageJson, /"name": "shengzhi-podcast-library"/);
  assert.match(packageJson, /"next": "16\.3\.0"/);
  assert.doesNotMatch(packageJson, /vinext|wrangler|cloudflare\/vite-plugin/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  assert.doesNotMatch(apiClient, /NEXT_PUBLIC_PNLAB_API|127\.0\.0\.1:8787/);
  assert.match(nextConfig, /PNLAB_API_ORIGIN/);
  assert.match(nextConfig, /source: "\/api\/:path\*"/);
  await assert.rejects(access(new URL("app/_sites-preview", projectRoot)));
});

test("uses one shared product mark for the shell and browser icon", async () => {
  const [shell, brandMark, favicon] = await Promise.all([
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../public/brand-mark.svg", import.meta.url), "utf8"),
    readFile(new URL("../../public/favicon.svg", import.meta.url), "utf8"),
  ]);

  assert.match(shell, /<Image className="brand-mark" src="\/brand-mark\.svg"/);
  assert.match(brandMark, /<svg width="48" height="48" viewBox="0 0 48 48"/);
  assert.match(brandMark, /fill="#7257E8"/);
  assert.match(brandMark, /fill="#F3C969"/);
  assert.equal(brandMark, favicon, "favicon and shell asset should stay visually identical");
});

test("keeps root CSS files as explicit manifests", async () => {
  const [globalsManifest, podwiseManifest, layout, responsiveCss, touchCss] = await Promise.all([
    readStyleManifest("globals.css"),
    readStyleManifest("podwise-alignment.css"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/touch-interactions.css", import.meta.url), "utf8"),
  ]);

  assert.match(globalsManifest, /^@import "tailwindcss";/);
  assert.match(globalsManifest, /@import "\.\/globals-foundation\.css";/);
  assert.match(globalsManifest, /@import "\.\/globals-responsive\.css";/);
  assert.match(podwiseManifest, /@import "\.\/podwise-shell-episode\.css";/);
  assert.match(podwiseManifest, /@import "\.\/podwise-mindmap\.css";/);
  for (const manifest of [globalsManifest, podwiseManifest]) {
    const withoutComments = manifest.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    assert.match(
      withoutComments,
      /^(?:@import "[^"]+";\s*)+$/,
      "root stylesheet must contain imports only",
    );
  }
  assert.match(layout, /import "\.\/globals\.css";/);
  assert.match(layout, /import "\.\/podwise-alignment\.css";/);
  assert.equal((layout.match(/import "\.\/responsive-system\.css";/g) || []).length, 1);
  assert.equal((layout.match(/import "\.\/touch-interactions\.css";/g) || []).length, 1);
  assert.match(responsiveCss, /\.mobile-nav\s*\{[^}]*height:\s*var\(--mobile-nav-height\)/s);
  assert.match(touchCss, /\.mobile-nav a,[\s\S]*user-select:\s*none/s);
});

test("unwraps structured API errors without exposing JSON envelopes", async () => {
  const apiClient = await readFile(new URL("../../lib/api.ts", import.meta.url), "utf8");

  assert.match(apiClient, /JSON\.parse\(raw\)/);
  assert.match(apiClient, /typeof payload\.detail === "string"/);
  assert.match(apiClient, /response\.status === 204/);
});

test("ships the Maple Mono webfont and keeps locale persistence without a home chrome switch", async () => {
  const [css, shell, provider] = await Promise.all([
    readGlobalStyles(),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/LanguageProvider.tsx", import.meta.url), "utf8"),
  ]);

  await Promise.all([
    access(new URL("../../public/fonts/MapleMono-NF-CN-Regular.woff2", import.meta.url)),
    access(new URL("../../public/fonts/MapleMono-NF-CN-Bold.woff2", import.meta.url)),
  ]);
  assert.match(css, /font-family: "Maple Mono NF CN"/);
  assert.match(css, /\/fonts\/MapleMono-NF-CN-Regular\.woff2/);
  assert.match(css, /\/fonts\/MapleMono-NF-CN-Bold\.woff2/);
  assert.doesNotMatch(shell, /className="language-switch"/);
  assert.doesNotMatch(shell, />中文<\/button>|>EN<\/button>/);
  assert.match(provider, /shengzhi-locale/);
  assert.match(provider, /document\.documentElement\.lang/);
  assert.match(provider, /const \[preferencesLoaded, setPreferencesLoaded\] = useState\(false\)/);
  assert.match(provider, /setPreferencesLoaded\(true\)/);
  assert.match(provider, /queueMicrotask/);
  assert.equal(provider.match(/if \(!preferencesLoaded\) return;/g)?.length, 3);
  assert.doesNotMatch(provider, /setTimeout|clearTimeout/);
  assert.ok(
    provider.indexOf('localStorage.getItem("shengzhi-locale")') < provider.indexOf('localStorage.setItem("shengzhi-locale"'),
    "saved preferences must be read before persistence effects can write defaults",
  );
});

test("keeps the global sidebar aligned to Podwise without exposing local-only navigation", async () => {
  const [shell, layout, css, globals] = await Promise.all([
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/sidebar-alignment.css", import.meta.url), "utf8"),
    readGlobalStyles(),
  ]);

  assert.match(shell, /\/dashboard\/home/);
  assert.match(shell, /\/dashboard\/ask/);
  assert.match(shell, /\/dashboard\/episodes/);
  assert.doesNotMatch(shell, /label: text\("处理任务", "Jobs"\)/);
  assert.doesNotMatch(shell, /className="library-mini-nav"/);
  assert.doesNotMatch(shell, /Mobile App/);
  assert.match(shell, /className="sidebar-help"/);
  assert.match(shell, /event\.key === "Escape"/);
  assert.match(shell, /helpTriggerRef\.current\?\.focus/);
  assert.match(shell, /role="tablist"/);
  assert.match(shell, /"profile-chip active" : "profile-chip"/);
  assert.match(shell, /\/dashboard\/billing/);
  assert.match(shell, /name="moon-star" size=\{16\}/);
  assert.match(shell, /href="\/dashboard\/settings"/);
  assert.equal((layout.match(/import "\.\/sidebar-alignment\.css";/g) || []).length, 1);
  assert.match(css, /\.sidebar\s*\{[^}]*width:\s*var\(--app-sidebar-width\)/s);
  assert.match(css, /\.side-nav\s*\{[^}]*width:\s*var\(--app-sidebar-content-width\)/s);
  assert.match(css, /\.sidebar-help\s*\{[^}]*width:\s*var\(--app-sidebar-content-width\);[^}]*height:\s*36px/s);
  assert.match(css, /\.theme-switch\s*\{[^}]*width:\s*var\(--app-sidebar-content-width\);[^}]*height:\s*36px/s);
  assert.match(css, /\.profile-chip\s*\{[^}]*width:\s*var\(--app-sidebar-content-width\);[^}]*height:\s*56px/s);
  assert.match(css, /\.account-menu-dismiss\s*\{[^}]*inset:\s*0 0 0 var\(--app-sidebar-width\)/s);
  assert.match(globals, /--app-sidebar-width:\s*176px/);
  assert.match(globals, /--app-sidebar-content-width:\s*151px/);
  assert.match(globals, /--app-shell-gap:\s*8px/);
  assert.match(css, /@media \(max-width:\s*900px\)[\s\S]*repeat\(4, 1fr\)/s);
});

test("centralizes Podwise floating page chrome and proven hover states", async () => {
  const [shell, topbar, scrollChrome, layout, frameworkCss, libraryRow, libraryRowsCss] = await Promise.all([
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/DashboardTopbar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/DashboardScrollChrome.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/library-episode-row.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/library-rows.css", import.meta.url), "utf8"),
  ]);

  assert.match(shell, /import \{ DashboardTopbar, DashboardTopbarAction \}/);
  assert.match(shell, /window\.scrollY > 60/);
  assert.match(shell, /dashboard-go-top is-visible/);
  assert.match(shell, /DashboardScrollChromeProvider/);
  assert.match(shell, /scrollChrome\.state\.registered/);
  assert.match(shell, /<DashboardTopbarAction className="topbar-hotkeys"/);
  assert.match(shell, /<DashboardTopbarAction className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /<DashboardTopbarAction className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  assert.match(shell, /const handleFeedback = useCallback\(\(\) => undefined, \[\]\)/);
  assert.doesNotMatch(shell, /isPrimaryDashboardPage|isLibraryIndex|ask-feedback|ask-find-more|library-find-more|topbar-home-share|episode-topbar-discover|episode-topbar-add|add-content-feedback|add-content-find-more|topbar-queue/);
  assert.match(topbar, /data-ui-chrome="floating-controls"/);
  assert.match(topbar, /data-ui-control="floating-icon"/);
  assert.match(topbar, /title=\{label\}/);
  assert.match(scrollChrome, /type ScrollTarget = Window \| HTMLElement/);
  assert.match(scrollChrome, /target instanceof Window \? target\.scrollY : target\.scrollTop/);
  assert.match(scrollChrome, /titleAnchorRef\.current\.getBoundingClientRect\(\)\.bottom < scrollOrigin/);
  assert.match(scrollChrome, /currentTarget\.getBoundingClientRect\(\)\.top \+ currentTarget\.clientTop/);
  assert.match(scrollChrome, /Number\.parseFloat\(window\.getComputedStyle\(element\)\.top\)/);
  assert.match(scrollChrome, /stickyElements\.length === stickyRefs\.length/);
  assert.match(scrollChrome, /window\.requestAnimationFrame\(publish\)/);
  assert.match(scrollChrome, /goTopInclusive \? scrollTop >= goTopThreshold : scrollTop > goTopThreshold/);
  assert.match(scrollChrome, /scrollTargetRef\.current \|\| window/);
  assert.doesNotMatch(layout, /settings-(?:alignment|asr|provider|llm)\.css/);
  assert.doesNotMatch(layout, /billing\.css/);
  assert.equal((layout.match(/import "\.\/ui-framework\.css";/g) || []).length, 1);
  assert.match(frameworkCss, /\.topbar\.dashboard-topbar:not\(\.episode-topbar\)\s*\{[^}]*position:\s*sticky;[^}]*height:\s*48px;[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*pointer-events:\s*none/s);
  assert.match(frameworkCss, /\.topbar\.dashboard-topbar \.topbar-icon,\s*\.topbar\.dashboard-topbar \.topbar-back\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;[^}]*border-radius:\s*50%;[^}]*backdrop-filter:\s*blur\(8px\) saturate\(1\.5\)/s);
  assert.match(frameworkCss, /--ui-floating-control-surface:[^;]*55%/);
  assert.match(frameworkCss, /--ui-floating-control-surface-hover:[^;]*80%/);
  assert.match(frameworkCss, /--ui-motion-fast:\s*150ms/);
  assert.match(frameworkCss, /\.dashboard-scroll-scrim\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--surface-paper\) 65%, transparent\);[^}]*backdrop-filter:\s*blur\(24px\) saturate\(1\.5\);[^}]*transition:\s*height/s);
  assert.match(frameworkCss, /\.topbar\.dashboard-topbar \.dashboard-go-top:not\(\.is-visible\)[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;[^}]*translateY\(-8px\)/s);
  assert.match(frameworkCss, /@media \(max-width:\s*639px\)[\s\S]*?\.topbar\.dashboard-topbar:not\(\.episode-topbar\)\s*\{[^}]*height:\s*40px;[^}]*padding-inline:\s*16px/s);
  assert.match(frameworkCss, /@media \(max-width:\s*639px\)[\s\S]*?\.topbar\.dashboard-topbar \.topbar-actions\s*\{[^}]*gap:\s*4px/s);
  assert.match(frameworkCss, /\.topbar\.dashboard-topbar \.topbar-hotkeys\s*\{[^}]*display:\s*none/s);
  assert.match(libraryRow, /<LibraryEpisodeRowSurface/);
  const librarySurface = await readFile(new URL("../../app/dashboard/episodes/library-episode-row-surface.tsx", import.meta.url), "utf8");
  assert.match(librarySurface, /data-ui-interactive="surface"/);
  assert.match(libraryRowsCss, /\.library-episode-row\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*0 1px 2px/s);
  assert.match(frameworkCss, /\[data-ui-interactive="surface"\]:hover\s*\{[^}]*background:\s*var\(--ui-hover-surface\)/s);
});

test("ships a five-state cross-page Scroll Chrome browser matrix", async () => {
  const [matrix, labPackage] = await Promise.all([
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/scroll-chrome-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  for (const viewport of ["phone-320", "phone-390", "tablet-768", "desktop-1024", "desktop-1440"]) {
    assert.match(matrix, new RegExp(`name: "${viewport}"`));
  }
  for (const route of [
    "/dashboard/episodes",
    "/dashboard/podcasts",
    "/dashboard/clips",
    "/dashboard/lists",
  ]) {
    assert.match(matrix, new RegExp(route.replaceAll("/", "\\/")));
  }
  assert.match(matrix, /fetchJson\("\/api\/discovery\/collections"\)/);
  assert.match(matrix, /fetchJson\("\/api\/podcasts"\)/);
  assert.match(matrix, /fetchJson\("\/api\/ai\/runs\?limit=100"\)/);
  assert.match(matrix, /run\.task === "ask" && run\.status === "SUCCEEDED"/);
  assert.match(matrix, /phases\.initial = await readState/);
  assert.match(matrix, /readySelector: "\.episode-identity h1"/);
  assert.match(matrix, /waitForSelector\(route\.readySelector, \{ state: "visible", timeout: 15_000 \}\)/);
  assert.match(matrix, /page\.on\("pageerror"/);
  assert.match(matrix, /episodeApiResponses/);
  assert.match(matrix, /bodyText: document\.body\?\.innerText\.slice\(0, 1_000\)/);
  assert.match(matrix, /phases\.middle = await readState/);
  assert.match(matrix, /phases\.docked = await readState/);
  assert.match(matrix, /phases\.reverse = await readState/);
  assert.match(matrix, /phases\.goTop = await readState/);
  assert.match(matrix, /waitForStableScrollHeight\(page\)/);
  assert.match(matrix, /isPlayerHistoryRequest\(url\)/);
  assert.match(matrix, /neutralizedPlayerHistoryAborts\.push\(failure\)/);
  assert.match(matrix, /skipped: "sticky-threshold-unreachable"/);
  assert.match(matrix, /browser reached \$\{phases\.afterSticky\.scrollTop\}px instead of/);
  assert.match(matrix, /titleAnchorRect\.y \+ phases\.docked\.titleAnchorRect\.height < 0/);
  assert.match(matrix, /stickyRect\.y <= phases\.docked\.stickyTop \+ 0\.5/);
  assert.match(matrix, /\.dashboard-go-top\.is-visible/);
  assert.match(matrix, /Math\.abs\(control\.rect\.width - 32\)/);
  assert.match(matrix, /state\.overflow > 0\.5/);
  assert.match(matrix, /process\.exitCode = 1/);
  assert.match(labPackage, /"scroll-matrix": "node scripts\/scroll-chrome-matrix\.mjs"/);
});

test("ships one route-independent shared Topbar action contract", async () => {
  const [shell, frameworkCss, settingsCss, billingCss, matrix, labPackage] = await Promise.all([
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/settings-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/billing.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/shared-topbar-actions-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  assert.equal((shell.match(/className="topbar-hotkeys"/g) || []).length, 1);
  assert.equal((shell.match(/className="topbar-feedback"/g) || []).length, 1);
  assert.equal((shell.match(/className="topbar-add-content"/g) || []).length, 1);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new"/);
  assert.match(shell, /onClick=\{handleFeedback\}/);
  assert.doesNotMatch(shell, /handleFeedback[\s\S]{0,120}setDemoNotice|handleFeedback[\s\S]{0,120}router\./);
  assert.match(frameworkCss, /\.topbar\.dashboard-topbar \.topbar-hotkeys:focus-visible\s*\{[^}]*outline:\s*none/s);
  assert.doesNotMatch(settingsCss, /topbar > \.topbar-actions\s*\{[^}]*display:\s*none/s);
  assert.doesNotMatch(billingCss, /topbar > \.topbar-actions > a:first-of-type\s*\{[^}]*display:\s*none/s);
  for (const viewport of ["phone-320", "phone-390", "tablet-768", "desktop-1024", "desktop-1440"]) {
    assert.match(matrix, new RegExp(`name: "${viewport}"`));
  }
  for (const route of ["home", "ask", "library", "episode-detail", "podcast-detail", "discovery", "search", "add-content", "settings", "billing"]) {
    assert.match(matrix, new RegExp(`name: "${route}"`));
  }
  assert.match(matrix, /visible persistent action count/);
  assert.match(matrix, /Feedback caused a network mutation/);
  assert.match(matrix, /Feedback created a demo notice/);
  assert.match(matrix, /blockedBackgroundMutations/);
  assert.match(matrix, /url\.pathname === "\/dashboard\/new"/);
  assert.match(labPackage, /"shared-topbar-actions-matrix": "node scripts\/shared-topbar-actions-matrix\.mjs"/);
});

test("plans Scroll Chrome threshold probes only when the geometry is reachable", () => {
  assert.deepEqual(
    planStickyThresholdProbe({ maxScrollTop: 180, stickyRectY: 217, stickyTop: 48 }),
    {
      afterScrollTop: 171,
      beforeScrollTop: 167,
      maxScrollTop: 180,
      reachable: true,
      stickyThreshold: 169,
    },
  );
  assert.deepEqual(
    planStickyThresholdProbe({ maxScrollTop: 124, stickyRectY: 217, stickyTop: 48 }),
    {
      afterScrollTop: 171,
      beforeScrollTop: 167,
      maxScrollTop: 124,
      reachable: false,
      stickyThreshold: 169,
    },
  );
  assert.equal(planStickyThresholdProbe({ maxScrollTop: 124, stickyRectY: undefined, stickyTop: 48 }), null);
});

test("ships the Podwise-aligned local typography, semantic tokens, and Lucide icon boundary", async () => {
  const [layout, css, alignmentCss, transcriptCss, iconSource, packageJson] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readGlobalStyles(),
    readPodwiseStyles(),
    readFile(new URL("../../app/episode-transcript.css", import.meta.url), "utf8"),
    readFile(new URL("../../components/AppIcon.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(layout, /@fontsource-variable\/inter/);
  assert.match(layout, /@fontsource\/roboto-mono\/400\.css/);
  assert.match(css, /--surface-canvas:\s*#fbfaf7/);
  assert.match(css, /--surface-paper:\s*#fffdf8/);
  assert.match(css, /--accent-primary:\s*#7257e8/);
  assert.match(css, /--font-ui:\s*"Inter Variable"/);
  assert.match(iconSource, /from "lucide-react"/);
  assert.match(iconSource, /satisfies Record<string, LucideIcon>/);
  assert.match(packageJson, /"lucide-react"/);
  assert.match(alignmentCss, /grid-template-columns:\s*var\(--app-sidebar-width\) minmax\(0, 1fr\)/);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)/);
  assert.match(alignmentCss, /height:\s*56px/);
  assert.match(alignmentCss, /workspace-content-summary\s*\{[^}]*min\(672px/s);
  assert.match(alignmentCss, /episode-actions button,[\s\S]*min-height:\s*36px/);
  assert.match(alignmentCss, /workspace-tabs button\s*\{[^}]*height:\s*40px/s);
  assert.match(transcriptCss, /transcript-variant-page \.transcript-sentence-list\s*\{[^}]*min\(672px/s);
  assert.match(transcriptCss, /transcript-turn-copy\s*\{[^}]*font-size:\s*18px;[^}]*line-height:\s*29\.25px/s);
  assert.match(transcriptCss, /transcript-turn-time\s*\{[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
  assert.match(alignmentCss, /workspace-content-shownotes\s*\{[^}]*min\(672px[^}]*padding-top:\s*16px/s);
  assert.match(alignmentCss, /shownotes-prose\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*28px/s);
  assert.doesNotMatch(alignmentCss, /shownotes-prose > br\s*\{[^}]*display:\s*none/s);
  assert.match(css, /shownotes-prose a\s*\{[^}]*color:\s*inherit;[^}]*font-weight:\s*700;[^}]*text-decoration:\s*underline;[^}]*text-decoration-color:\s*currentColor/s);
  assert.match(css, /shownotes-prose a:hover\s*\{[^}]*color:\s*inherit;[^}]*text-decoration-color:\s*currentColor/s);
  assert.doesNotMatch(alignmentCss, /shownotes-prose a\s*\{[^}]*color:\s*var\(--accent-primary\)/s);
});

test("ships the Podwise-inspired local library shell without fake integrations", async () => {
  const [playerSource, playerMedia, youtubeMedia, localAudioAdapter, globalPlayer, compactPlayer, youtubePlayer, playerProgress, playerSettings, queueDrawer, hotkeysDialog, shell, settingsPage, llmSettings, addPage, addWorkbench, css, playerCss, playerSettingsCss, queueCss, hotkeysCss] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-youtube-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/local-audio-adapter.ts", import.meta.url), "utf8"),
    readFile(new URL("../../components/GlobalPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/CompactPlayerSurface.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/YouTubePlayerFrame.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerProgress.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerSettingsDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerQueueDrawer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerHotkeysDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    Promise.all(["page.tsx", "settings-page-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["llm-provider-settings.tsx", "llm-provider-settings-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/new/page.tsx", import.meta.url), "utf8"),
    Promise.all(["AddContentWorkbench.tsx", "AddContentWorkbenchSurface.tsx"].map(name => readFile(new URL("../../components/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readGlobalStyles(),
    readFile(new URL("../../app/player-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-settings.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-queue.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-hotkeys.css", import.meta.url), "utf8"),
  ]);
  const hotkeysMatrixPackage = await readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8");
  const player = `${playerSource}\n${globalPlayer}\n${playerProgress}\n${playerSettings}\n${queueDrawer}\n${hotkeysDialog}`;
  const settings = `${settingsPage}\n${llmSettings}`;
  assert.match(player, /Global player/);
  assert.match(player, /Keyboard shortcuts/);
  assert.match(globalPlayer, /function YouTubeGlobalPlayer/);
  assert.match(globalPlayer, /className=\{workspaceMode[\s\S]*"workspace-player-card expanded-player-surface is-youtube stable-youtube-player stable-workspace-player"[\s\S]*`\$\{expanded \? "expanded-player expanded-player-surface" : "global-player"\} is-youtube`\}/s);
  assert.match(player, /name=\{playing \? "pause" : "play"\}/);
  assert.match(player, /name="locate"/);
  assert.match(globalPlayer, /function openTranscriptFromSurface/);
  assert.match(globalPlayer, /onClick=\{\(\) => openTranscriptFromSurface\(onOpenTranscript\)\}/);
  assert.doesNotMatch(globalPlayer, /window\.location\.(?:assign|replace)|window\.location\.href\s*=/);
  assert.match(player, /name="scissors"/);
  assert.match(player, /name="list-end"/);
  assert.match(globalPlayer, /<PlayerProgress/);
  assert.match(globalPlayer, /const expandedSurface = expanded \|\| workspaceMode;[\s\S]*className=\{expandedSurface \? "expanded-youtube-player" : `compact-youtube-player\$\{videoVisible \? "" : " is-hidden"\}`\}[\s\S]*aria-hidden=\{!expandedSurface && !videoVisible\}/s);
  assert.match(playerCss, /\.compact-youtube-player\.is-hidden\s*\{[^}]*display:\s*none/s);
  assert.match(compactPlayer, /<button[\s\S]*onClick=\{onToggleVideo\}[\s\S]*name="tv-play"/s);
  assert.match(globalPlayer, /<YouTubePlayerFrame[\s\S]*command=\{mediaCommand\}[\s\S]*onCurrentTime=\{onMediaTime\}/s);
  assert.match(globalPlayer, /<YouTubePlayerFrame[\s\S]*\/>\s*<\/div>\s*\{workspaceMode \? <>/s);
  assert.match(playerSource, /usePlayerMedia\(\{/);
  assert.match(playerMedia, /current\.media\?\.kind === "youtube"[\s\S]*releaseLocalAudioForVideo\(audio\)/s);
  assert.match(localAudioAdapter, /export function releaseLocalAudioForVideo[\s\S]*audio\.pause\(\);[\s\S]*audio\.removeAttribute\("src"\);[\s\S]*audio\.load\(\)/s);
  assert.match(playerMedia, /current\?\.id === episode\.id[\s\S]*dispatchMediaCommand\("play", pendingStart\.current\)/s);
  assert.doesNotMatch(playerMedia, /dispatchMediaCommand\("seek", pendingStart\.current\);\s*dispatchMediaCommand\("play"\)/s);
  assert.match(youtubeMedia, /useYouTubeMedia|createNextYouTubeCommand/);
  assert.match(playerSource, /current && current\.media\?\.kind !== "youtube" \? <track/);
  assert.match(playerSource, /function RouteAwareGlobalPlayer[\s\S]*isEpisodeDetailPathname\(pathname\)[\s\S]*resolveWorkspaceLayout\(searchParams\.get\("layout"\), preference, desktop, workspaceReady\) === "player";[\s\S]*mediaSurfaceActive=\{!workspaceMode \|\| props\.current\.media\?\.kind === "youtube"\}[\s\S]*workspaceMode=\{workspaceMode\}/s);
  assert.match(playerSource, /registerWorkspaceTranscriptHandler[\s\S]*workspaceTranscriptHandlerRef\.current\(target, currentTime\)/s);
  assert.match(playerSource, /<Suspense fallback=\{null\}>[\s\S]*<RouteAwareGlobalPlayer/s);
  assert.match(youtubePlayer, /script\.src = "https:\/\/www\.youtube\.com\/iframe_api"/);
  assert.match(youtubePlayer, /host: "https:\/\/www\.youtube-nocookie\.com"/);
  assert.match(youtubePlayer, /command\.action === "play"[\s\S]*command\.seconds != null[\s\S]*seekTo[\s\S]*playVideo\(\)/s);
  assert.match(youtubePlayer, /command\.action === "pause"[\s\S]*pauseVideo\(\)[\s\S]*seekTo/s);
  assert.match(playerProgress, /mode === "compact"/);
  assert.match(playerProgress, /onClick=\{onExpand\}/);
  assert.match(playerProgress, /mode === "expanded" \? \([\s\S]*className=\{`player-progress-preview/s);
  const compactProgressBranch = playerProgress.match(/if \(mode === "compact"\) \{([\s\S]*?)\n\s{2}\}\n\n\s{2}return \(/)?.[1] || "";
  assert.doesNotMatch(compactProgressBranch, /onPointerMove|onPointerLeave|player-progress-preview/);
  assert.match(playerProgress, /onChange=\{\(event\) => onSeek\?\./);
  assert.match(globalPlayer, /aria-expanded=\{settingsOpen\}/);
  assert.doesNotMatch(globalPlayer, /queue\.length|queue-count/);
  assert.match(player, /<PlayerQueueDrawer/);
  assert.match(player, /openQueueDrawer/);
  assert.match(player, /closeDrawer/);
  assert.match(queueDrawer, /createPortal/);
  assert.match(queueDrawer, /className="queue-drawer-layer"/);
  assert.match(queueDrawer, /role="dialog"/);
  assert.match(queueDrawer, /aria-modal="true"/);
  assert.match(queueDrawer, /queue-now-card/);
  assert.match(queueDrawer, /queue-up-next/);
  assert.match(queueDrawer, /name="list-plus"/);
  assert.match(queueDrawer, /aria-live="polite"/);
  assert.match(queueDrawer, /keepFocusInside/);
  assert.match(queueDrawer, /TouchSensor/);
  assert.match(queueDrawer, /restrictToParentElement/);
  assert.match(queueDrawer, /sortableKeyboardCoordinates/);
  assert.match(queueDrawer, /data-queue-episode/);
  assert.match(queueDrawer, /onRefresh/);
  assert.match(queueDrawer, /onReorder/);
  assert.doesNotMatch(queueDrawer, /queue-remove-button|Remove from queue/);
  for (const route of ["episodes", "podcasts", "clips", "lists"]) assert.ok(shell.includes(`"/dashboard/${route}"`));
  assert.match(shell, /\? libraryIndexRoute/);
  assert.doesNotMatch(shell, /const isLibraryRoute/);
  assert.match(settings, /aria-describedby="developer-test-fee-note"/);
  assert.match(settings, /Testing sends one model request and may incur charges/);
  assert.match(settings, /name: "Notion"/);
  assert.match(settings, /name: "Readwise"/);
  assert.match(settings, /未连接 · DEMO/);
  assert.match(addPage, /AddContentWorkbench page/);
  assert.match(addWorkbench, /YouTube/);
  assert.match(addWorkbench, /小宇宙/);
  assert.match(addWorkbench, /public RSS URL/);
  assert.match(addWorkbench, /<ImportFlowDialog/);
  assert.match(`${addPage}\n${addWorkbench}`, /YouTube[\s\S]*小宇宙/);
  assert.match(shell, /episode-page-frame/);
  assert.match(shell, /episode-topbar/);
  assert.match(shell, /DashboardScrollChromeProvider/);
  assert.match(shell, /className="dashboard-scroll-scrim"/);
  assert.match(shell, /style=\{\{ height: `\$\{scrollChrome\.state\.scrimHeight\}px` \}\}/);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /<DashboardTopbar/);
  assert.match(shell, /isPodcastDetail \? "podcast-detail-topbar"/);
  assert.match(css, /\.page-frame\.episode-page-frame\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.page-frame\.episode-page-frame\s*\{[^}]*padding:\s*0;/s);
  assert.match(css, /\.workspace-content-mindmap\s*\{[^}]*1320px/s);
  assert.match(playerCss, /\.global-player\s*\{[^}]*min-height:\s*56px/s);
  assert.match(playerCss, /\.global-player\s*\{[^}]*grid-template-rows:\s*14px 32px;[^}]*grid-template-areas/s);
  assert.match(playerCss, /\.compact-player-progress\s*\{[^}]*grid-area:\s*progress;[^}]*height:\s*14px/s);
  assert.match(playerCss, /\.expanded-player-times\s*\{[^}]*font-family:\s*var\(--font-mono\)/s);
  assert.match(playerCss, /\.expanded-player-cover\s*\{[^}]*width:\s*96px;[^}]*height:\s*96px/s);
  const coverMotion = await readFile(new URL("../../components/compact-player-cover.module.css", import.meta.url), "utf8");
  assert.match(compactPlayer, /coverStyles\.art/);
  assert.match(coverMotion, /animation:\s*spin 4s linear infinite/);
  assert.match(coverMotion, /animation-play-state:\s*paused/);
  assert.match(coverMotion, /animation-play-state:\s*running/);
  assert.match(coverMotion, /rotate\(360deg\)/);
  assert.doesNotMatch(globalPlayer, /expanded-player-cover[\s\S]{0,160}is-playing/);
  assert.match(coverMotion, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?animation:\s*none/s);
  assert.match(playerSettingsCss, /\.player-settings-dialog\s*\{[^}]*width:\s*384px;[^}]*height:\s*322px/s);
  assert.match(playerSettingsCss, /\.player-settings-layer\s*\{[^}]*z-index:\s*140;[^}]*backdrop-filter:\s*blur\(4px\)/s);
  assert.match(playerSettingsCss, /@keyframes player-settings-dialog-out/);
  assert.doesNotMatch(playerCss, /player-settings-(?:layer|dialog|group|slider|ok)/);
  assert.match(playerCss, /@media \(max-width:\s*1023px\)[\s\S]*\.global-player,[\s\S]*\.expanded-player\s*\{[^}]*left:\s*4px;[^}]*bottom:\s*var\(--mobile-nav-height/s);
  assert.match(playerCss, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(queueCss, /\.queue-drawer-layer\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s);
  assert.match(queueCss, /\.queue-drawer-layer::before\s*\{[^}]*inset:\s*0;[^}]*backdrop-filter:\s*blur\(4px\)/s);
  assert.match(queueCss, /\.queue-drawer-layer \.queue-drawer\s*\{[^}]*width:\s*min\(100%, 576px\);[^}]*border-radius:\s*10px 10px 0 0/s);
  assert.match(queueCss, /\.queue-drawer-scroll\s*\{[^}]*max-height:\s*40vh/s);
  assert.match(queueCss, /\.queue-drag-handle\s*\{[^}]*cursor:\s*grab;[^}]*touch-action:\s*none/s);
  assert.match(queueCss, /\.queue-list\s*\{[^}]*display:\s*flex;[^}]*overflow:\s*visible;[^}]*padding:\s*0;/s);
  assert.match(queueCss, /\.queue-drawer \.queue-list article\s*\{[^}]*height:\s*64px;[^}]*padding:\s*4px/s);
  assert.match(queueCss, /\.queue-drawer \.queue-list article > button\.queue-episode-button\s*\{[^}]*height:\s*56px;[^}]*display:\s*flex;[^}]*gap:\s*8px;[^}]*padding:\s*0/s);
  assert.match(queueCss, /\.queue-drawer \.queue-episode-copy strong\s*\{[^}]*white-space:\s*normal/s);
  assert.doesNotMatch(css, /\.queue-list article > button:first-child|\.queue-list article strong/);
  assert.match(queueCss, /@media \(max-width:\s*1023px\)[\s\S]*\.queue-drawer-scroll\s*\{[^}]*max-height:\s*60vh/s);
  assert.match(queueCss, /@media \(max-width:\s*639px\)[\s\S]*grid-template-rows:\s*36px 32px/s);
  assert.doesNotMatch(queueCss, /\.queue-footer-save span\s*\{[^}]*display:\s*none/s);
  assert.match(hotkeysCss, /\.hotkeys-dialog\s*\{[^}]*width:\s*min\(512px[^}]*padding:\s*24px;[^}]*border-radius:\s*8px/s);
  assert.match(hotkeysCss, /\.hotkeys-dialog::backdrop\s*\{[^}]*backdrop-filter:\s*blur\(4px\)/s);
  assert.match(hotkeysCss, /\.hotkeys-heading\s*\{[^}]*min-height:\s*18px;[^}]*padding:\s*0;[^}]*border-bottom:\s*0/s);
  assert.match(hotkeysCss, /\.hotkeys-heading > button\s*\{[^}]*top:\s*16px;[^}]*right:\s*16px;[^}]*width:\s*16px;[^}]*height:\s*16px/s);
  assert.match(hotkeysCss, /\.hotkey-groups\s*\{[^}]*grid-template-columns:\s*repeat\(2[^}]*gap:\s*8px;[^}]*padding:\s*16px 0 0/s);
  assert.match(hotkeysCss, /\.hotkey-groups > p\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(hotkeysCss, /\.hotkeys-dialog kbd\s*\{[^}]*min-width:\s*26px;[^}]*min-height:\s*22px;[^}]*padding:\s*0 8px;[^}]*border-radius:\s*4px;[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
  assert.match(hotkeysDialog, /hotkeys = \[/);
  assert.match(hotkeysDialog, /Toggle sync with audio/);
  assert.match(hotkeysDialog, /useBackdropDismiss\(onClose\)/);
  assert.match(await readFile(new URL("../../components/use-backdrop-dismiss.ts", import.meta.url), "utf8"), /event\.clientX < rect\.left[\s\S]*event\.clientX > rect\.right[\s\S]*event\.clientY < rect\.top[\s\S]*event\.clientY > rect\.bottom/s);
  assert.match(hotkeysDialog, /\{\.\.\.backdropDismiss\}/);
  assert.doesNotMatch(hotkeysDialog, /hotkeys-footer|className="hotkey-group"|className="hotkey-list"|Global playback controls|Search library/);
  assert.match(hotkeysMatrixPackage, /"hotkeys-dialog-matrix": "node scripts\/hotkeys-dialog-matrix\.mjs"/);
});

test("ships one responsive contract for mobile navigation, playback, and overlays", async () => {
  const [layout, shell, icons, css, alignmentCss, playerCss, playerSettingsCss, queueCss, globalCss] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/AppIcon.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
    readPodwiseStyles(),
    readFile(new URL("../../app/player-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-settings.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-queue.css", import.meta.url), "utf8"),
    readGlobalStyles(),
  ]);

  assert.match(layout, /responsive-system\.css/);
  for (const stylesheet of ["player-alignment", "player-settings", "player-queue", "player-hotkeys"]) {
    assert.match(layout, new RegExp(`import "\\./${stylesheet}\\.css"`));
  }
  assert.match(shell, /className="mobile-nav"/);
  assert.match(css, /--mobile-nav-bar-height:\s*56px/);
  assert.match(css, /--compact-player-height:\s*56px/);
  assert.match(css, /--z-mobile-nav:\s*60/);
  assert.match(css, /--z-player:\s*65/);
  assert.match(css, /--z-player-drawer:\s*70/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /@media \(max-width:\s*1023px\)/);
  assert.match(css, /@media \(max-width:\s*600px\)/);
  assert.match(css, /@media \(max-width:\s*360px\)/);
  assert.match(css, /@media \(max-width:\s*360px\)[\s\S]*?\.topbar-actions\s*\{[^}]*width:\s*auto;[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/s);
  assert.match(css, /\.mobile-nav\s*\{[^}]*height:\s*var\(--mobile-nav-height\)/s);
  assert.match(css, /\.global-player\s*\{[^}]*bottom:\s*var\(--mobile-nav-height\)/s);
  assert.match(css, /body:has\(\.global-player\) \.page-frame\.episode-page-frame\s*\{[^}]*padding-bottom:\s*var\(--compact-player-height\)/s);
  assert.match(css, /body:has\(\.global-player\) \.page-frame\.episode-page-frame\s*\{[^}]*padding-bottom:\s*calc\(var\(--mobile-nav-height\) \+ var\(--compact-player-height\)\)/s);
  assert.doesNotMatch(css, /\.related-episodes\s*\{[^}]*padding:\s*0 14px 128px/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*?\.related-episodes > div:last-child\s*\{[^}]*height:\s*138px;[^}]*padding-block:\s*16px/s);
  assert.match(playerCss, /\.global-player\s*\{[^}]*height:\s*56px;[^}]*grid-template-rows:\s*14px 32px;[^}]*grid-template-areas/s);
  assert.match(playerCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.global-player,[\s\S]*?\.expanded-player\s*\{[^}]*right:\s*4px;[^}]*left:\s*4px;[^}]*bottom:\s*var\(--mobile-nav-height, 56px\)/s);
  assert.match(playerCss, /\.compact-player-cover\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px/s);
  assert.match(playerCss, /\.compact-player-progress\s*\{[^}]*transition:\s*none;/s);
  assert.match(playerSettingsCss, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.player-settings-layer,[\s\S]*?\.player-settings-dialog\s*\{[^}]*animation:\s*none/s);
  assert.match(playerCss, /\.compact-player-progress\s*\{[^}]*align-self:\s*start;/s);
  assert.match(playerCss, /\.compact-player-title\s*\{[^}]*transition:\s*none;/s);
  assert.match(playerCss, /@media \(hover:\s*hover\) and \(pointer:\s*fine\)[\s\S]*?\.global-player:hover\s*\{[^}]*height:\s*58px;[^}]*grid-template-rows:\s*16px 32px/s);
  assert.match(playerCss, /\.global-player:hover \.compact-player-progress\s*\{[^}]*transform:\s*translateY\(2px\)/s);
  assert.match(playerCss, /\.player-progress-track\s*\{[^}]*top:\s*6px;[^}]*right:\s*8px;[^}]*left:\s*8px;[^}]*height:\s*4px/s);
  assert.match(queueCss, /\.queue-drawer-layer\s*\{[^}]*z-index:\s*80;[^}]*inset:\s*0/s);
  assert.match(queueCss, /\.queue-drawer-layer \.queue-drawer\s*\{[^}]*width:\s*min\(100%, 576px\)/s);
  assert.match(css, /body:has\(\.global-player\) \.ask-sticky-composer/);
  assert.doesNotMatch(css, /ask-configure-model|ask-history-panel|ask-workbench-header/);
  assert.match(css, /max-height:\s*calc\(100dvh - var\(--mobile-nav-height\)\)/);
  assert.doesNotMatch(css, /\.topbar > div:first-child\s*\{/);
  assert.match(css, /\.topbar > div:first-child:not\(\.topbar-actions\)\s*\{[^}]*display:\s*none/s);
  assert.match(shell, /<span>\{item\.label\}<\/span>/);
  assert.match(icons, /CircleUser/);
  assert.match(icons, /"circle-user": CircleUser/);
  assert.match(shell, /href: "\/dashboard\/billing"[^}]*icon: "circle-user"/);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.mobile-nav\s*\{[^}]*z-index:\s*var\(--z-mobile-nav\);[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*backdrop-filter:\s*none/s);
  assert.doesNotMatch(`${alignmentCss}\n${playerCss}\n${globalCss}`, /(?:\.mobile-nav|\.global-player|\.expanded-player|\.player-drawer)\s*\{[^}]*z-index:\s*\d+/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.mobile-nav::before\s*\{[^}]*top:\s*-48px;[^}]*height:\s*104px;[^}]*linear-gradient/s);
  assert.doesNotMatch(globalCss, /^[ \t]*\.(?:sticky-player|mini-cover|global-player|player-cover-button|player-play|player-progress|now-playing|locate-button|clip-button|queue-button|expanded-player|collapse-player|expanded-cover|expanded-title|expanded-times|expanded-controls|expanded-tabs|playback-settings|player-drawer|drawer-heading|queue-current|drawer-queue|drawer-transcript|save-queue-button|queue-list|hotkey-list)\b/m);
  assert.match(playerCss, /\.expanded-player\s*\{[^}]*z-index:\s*var\(--z-player\)/s);
  assert.match(playerCss, /\.global-player,\s*\.expanded-player\s*\{[^}]*z-index:\s*var\(--z-player\)/s);
  assert.match(playerCss, /\.mini-cover\s*\{[^}]*display:\s*grid;[^}]*background:\s*var\(--purple\);[^}]*color:\s*white/s);
  assert.match(playerCss, /\.collapse-player\s*\{[^}]*font-size:\s*20px/s);
  assert.match(queueCss, /\.queue-drawer-layer \.queue-drawer\s*\{[^}]*z-index:\s*1/s);
  assert.match(css, /@media \(max-width:\s*1023px\)[\s\S]*?\.episode-ask-fab\s*\{[^}]*bottom:\s*calc\(var\(--mobile-nav-height\) \+ var\(--compact-player-height\) \+ 8px\);[^}]*width:\s*36px;[^}]*height:\s*36px;[^}]*display:\s*grid/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.mobile-nav a\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.mobile-nav a svg\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.mobile-nav a > span\s*\{[^}]*height:\s*20px;[^}]*font-size:\s*14px;[^}]*line-height:\s*20px/s);
});
