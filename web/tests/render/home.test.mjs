import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("keeps the home screen as compact Podwise-aligned content rails", async () => {
  const [home, homeData, customize, shell, rootLayout, homeLayout, css, addContentCss, sharedAddContentCss, railsCss, discoveryRailsCss, customizeCss, frameworkCss, workbench, sourceDialog, labPackage, matrix, cardMatrix, cardFixture] = await Promise.all([
    Promise.all(["page.tsx", "home-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/home/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../lib/home-data.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/home/home-customize-drawer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/Shell.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/home/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/home-shell.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/home-add-content.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/add-content.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/home-rails.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/home-discovery-rails.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/home-customize.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    Promise.all(["AddContentWorkbench.tsx", "AddContentWorkbenchSurface.tsx"].map(name => readFile(new URL("../../components/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/HomeSupportedSourcesDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/home-add-content-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/home-card-interaction-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/home-route-css-fixture.mjs", import.meta.url), "utf8"),
  ]);

  const sourceCss = await readFile(new URL("../../components/home-supported-sources.css", import.meta.url), "utf8");
  assert.match(home, /podwise-home-page \$\{transition.frame\}/);
  assert.match(home, /podwise-home-collection-rail/);
  assert.match(home, /<CollectionCover name=\{collection\.name\} description=\{collection\.description\}/);
  assert.match(home, /href="\/dashboard\/collections"/);
  assert.match(home, /\/dashboard\/collections\/\$\{encodeURIComponent\(collection\.id\)\}/);
  assert.doesNotMatch(home, /trending\/podcasts\?collection=/);
  assert.match(home, /collection\.episodes\.slice\(0, 3\)/);
  assert.match(home, /collection\.episode_count/);
  assert.match(home, /podwise-home-collection-card podwise-home-interactive-card ui-reveal-card is-collection/);
  assert.match(home, /podwise-home-popular-card podwise-home-interactive-card ui-reveal-card is-episode/);
  assert.match(home, /podwise-home-interactive-card ui-reveal-card is-podcast/);
  assert.match(home, /className="podwise-home-card-chevron ui-reveal-card-chevron" name="chevron-right"/);
  assert.match(home, /import \{ HOME_RETURN_POSITION_KEY, restoreHomePosition \} from "\.\/home-scroll-restoration"/);
  assert.match(home, /target\?\.closest\?\.\("a\[href\]"\)/);
  assert.doesNotMatch(home, /target instanceof Element|link instanceof HTMLAnchorElement/);
  assert.match(home, /querySelectorAll<HTMLElement>\("\[data-home-rail-key\]"\)/);
  assert.match(home, /addEventListener\("pointerdown", saveHomeReturnPosition, true\)/);
  assert.match(home, /event\.type === "click" && event\.detail !== 0/);
  assert.match(home, /capturedAt: performance\.now\(\)/);
  // Restoration lifecycle and user interruption are covered by direct behavior tests.
  assert.match(home, /restoreHomePosition\(homePageRef\.current, homeLoaded && preferencesLoaded\)/);
  assert.doesNotMatch(home, /按公共目录分类|From the public podcast catalog/);
  assert.match(home, /podwise-home-podcast-rail/);
  assert.match(home, /podwise-home-update-rail/);
  assert.match(home, /podcast\.following === true \|\| podcast\.following === 1/);
  assert.match(home, /data\?\.episodes\?\.slice\(0, 12\)/);

  assert.match(home, /podwise-home-recommendation-rail/);
  assert.match(home, /podwise-home-popular-podcast-rail/);
  assert.match(home, /podwise-home-popular-video-rail/);
  assert.match(home, /data-home-rail-key="popular-videos"/);
  assert.match(home, /podwise-home-popular-divider/);
  assert.match(home, /podwise-home-popular-podcast-list/);
  assert.match(home, /podwise-home-latest-rail/);
  assert.match(home, /podwise-home-latest-column/);
  assert.match(home, /podwise-home-customize-trigger/);
  assert.match(home, /HomeCustomizeDrawer/);
  assert.match(home, /HOME_SECTION_STORAGE_KEY = "shengzhi-home-sections"/);
  assert.match(home, /localStorage\.setItem\(HOME_SECTION_STORAGE_KEY/);
  assert.match(customize, /DndContext/);
  assert.match(customize, /SortableContext/);
  assert.doesNotMatch(customize, /DragOverlay/);
  assert.match(customize, /useSensor\(MouseSensor\)/);
  assert.match(customize, /TouchSensor, \{ activationConstraint: \{ delay: 180, tolerance: 5 \} \}/);
  assert.match(customize, /restrictToParentElement, restrictToVerticalAxis/);
  assert.match(customize, /modifiers=\{\[restrictToVerticalAxis, restrictToParentElement\]\}/);
  assert.match(customize, /onDragEnd=\{finishDrag\}/);
  assert.doesNotMatch(customize, /onDragOver=/);
  assert.match(customize, /arrayMove\(current, from, to\)/);
  assert.match(customize, /CSS\.Transform\.toString\(transform\)/);
  assert.match(customize, /transition: null/);
  assert.doesNotMatch(customize, /onMouseEnter/);
  assert.match(customize, /name=\{section\.visible \? "eye" : "eye-off"\}/);
  assert.match(homeData, /\/api\/episodes\?state=updates&sort=newest&limit=12/);
  assert.match(homeData, /\/api\/discovery\/home/);
  const homeHook = await readFile(new URL("../../app/dashboard/home/use-home-data.ts", import.meta.url), "utf8");
  assert.match(homeHook, /loadHomeData\(\{ request: api, signal \}\)/);
  assert.match(homeHook, /mergeHomeData\(next, previous\)/);
  assert.match(home, /retry: retryHome/);
  assert.match(home, /podwise-home-retry/);
  assert.match(homeData, /Promise\.allSettled/);
  assert.match(homeData, /requestWithRetry/);
  assert.doesNotMatch(home, /followedPodcastIds/);
  assert.match(home, /data\?\.discovery\?\.for_you/);
  assert.match(home, /data\?\.discovery\?\.popular_episodes/);
  assert.match(home, /data\?\.discovery\?\.popular_podcasts/);
  assert.match(home, /data\?\.discovery\?\.latest/);
  assert.doesNotMatch(home, /buildRecommendations|buildPopularEpisodes|buildPopularPodcasts/);
  assert.match(home, /\.slice\(0, 12\)/);
  assert.match(home, /name="hand-platter"/);
  assert.match(home, /name="disc"/);
  assert.match(home, /name="video"/);
  assert.match(home, /name="history"/);
  assert.doesNotMatch(home, /hero-panel|stats-strip|从声音到可检索知识|听得更少/);
  assert.doesNotMatch(shell, /topbar-note|language-switch|quality-pill/);
  assert.doesNotMatch(rootLayout, /home-(?:shell|rails|discovery-rails|customize|alignment|add-content)\.css/);
  assert.match(rootLayout, /import "\.\/add-content\.css"/);
  assert.match(homeLayout, /home-shell\.css";\s*import "\.\.\/\.\.\/home-rails\.css";\s*import "\.\.\/\.\.\/home-discovery-rails\.css";\s*import "\.\.\/\.\.\/home-customize\.css";\s*import "\.\.\/\.\.\/home-add-content\.css";/);
  assert.doesNotMatch(homeLayout, /import "\.\.\/\.\.\/add-content\.css"/);
  assert.match(sharedAddContentCss, /\.add-content-workbench\s*\{/);
  assert.match(workbench, /Search podcasts and episodes/);
  assert.match(workbench, /panelLayout \? text\("通过 URL 导入…", "Import via URL\.\.\."\)/);
  assert.match(workbench, /if \(!compact\) window\.requestAnimationFrame/);
  assert.match(workbench, /aria-haspopup="dialog" aria-expanded=\{sourcesOpen\}/);
  assert.match(workbench, /sourcesOpen \? <HomeSupportedSourcesDialog/);
  assert.match(workbench, /home-search-workbench/);
  assert.match(workbench, /home-search-form/);
  assert.match(workbench, /className="home-search-action home-search-import"/);
  assert.match(workbench, /name="chain-link" size=\{16\}/);
  assert.match(workbench, /className="home-search-action home-search-upload"/);
  assert.match(workbench, /className="add-content-toolbar home-search-toolbar"/);
  assert.match(workbench, /\{compact \|\| page \? submitButton : !panelLayout \? submitButton : null\}/);
  assert.match(workbench, /<Link href="\/dashboard\/new" className="home-search-entry"/);
  assert.match(workbench, /readOnly=\{compact\}/);
  assert.match(addContentCss, /\.podwise-home-page \.add-content-form\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*border-radius:\s*12px;[^}]*box-shadow:\s*0 10px 15px -3px/s);
  assert.doesNotMatch(addContentCss, /\.add-content-form:has\(\.add-content-input-row input:focus\)/);
  assert.match(addContentCss, /\.home-search-entry:focus-visible/);
  assert.doesNotMatch(addContentCss, /\.podwise-home-page \.add-content-form:focus-within/);
  assert.match(addContentCss, /\.podwise-home-page \.add-content-input-row\s*\{[^}]*min-height:\s*56px;[^}]*display:\s*flex;[^}]*padding:\s*16px 12px/s);
  assert.match(addContentCss, /\.podwise-home-page \.add-content-input-row > svg\s*\{[^}]*width:\s*16px;[^}]*color:\s*color-mix/s);
  assert.match(addContentCss, /\.podwise-home-page \.add-content-divider\s*\{[^}]*height:\s*1px;[^}]*background:\s*var\(--border-subtle\)/s);
  assert.match(addContentCss, /\.podwise-home-page \.add-mode-tabs\s*\{[^}]*height:\s*36px;[^}]*padding:\s*2px;[^}]*background:\s*var\(--surface-muted\)/s);
  assert.match(addContentCss, /\.podwise-home-page \.add-mode-tabs button\.active svg\s*\{[^}]*color:\s*var\(--accent-primary\)/s);
  assert.match(addContentCss, /\.podwise-home-page \.supported-trigger\s*\{[^}]*width:\s*24px;[^}]*height:\s*32px;[^}]*top:\s*2px/s);
  assert.match(addContentCss, /\.podwise-home-page \.upload-entry\s*\{[^}]*min-width:\s*102px;[^}]*height:\s*36px;[^}]*border:\s*1px dashed var\(--accent-primary\);[^}]*background:\s*#f0ecff/s);
  assert.match(addContentCss, /\.podwise-home-page \.add-submit-button\s*\{[^}]*min-width:\s*99px;[^}]*height:\s*36px;[^}]*background:\s*var\(--text-primary\)/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-form\s*\{[^}]*display:\s*grid;[^}]*padding:\s*16px/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-form \.add-content-input-row\s*\{[^}]*grid-template-columns:\s*16px minmax\(0, 1fr\) auto;[^}]*border-radius:\s*6px/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-form \.add-content-input-row\s*\{[^}]*height:\s*48px;[^}]*min-height:\s*48px/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-toolbar\s*\{[^}]*height:\s*56px;[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);[^}]*gap:\s*8px;[^}]*padding:\s*16px 0 0/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-action\s*\{[^}]*min-height:\s*40px;[^}]*background:\s*var\(--surface-muted\)/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-action svg\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px/s);
  assert.match(addContentCss, /\.podwise-home-page \.home-search-form \.add-submit-button:disabled\s*\{[^}]*opacity:\s*1;[^}]*background:\s*var\(--text-primary\)/s);
  assert.match(addContentCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-page \.home-search-form \.add-submit-button\s*\{[^}]*grid-column:\s*3;[^}]*width:\s*32px/s);
  assert.match(sharedAddContentCss, /\.add-page-grid\s*\{[^}]*background-size:\s*40px 40px;[^}]*animation:\s*add-page-grid-drift 1\.667s linear infinite/s);
  assert.match(sharedAddContentCss, /to \{ background-position: 40px 40px, 40px 40px; \}/);
  assert.match(sharedAddContentCss, /@keyframes add-page-grid-drift/);
  assert.match(sharedAddContentCss, /\.add-content-workbench\.is-page\s*\{[^}]*width:\s*min\(768px, 100%\)/s);
  assert.match(sharedAddContentCss, /\.add-content-workbench\.is-page\.home-search-workbench\s*\{[^}]*justify-content:\s*center/s);
  assert.match(sourceDialog, /useBackdropDismiss/);
  assert.match(sourceDialog, /if \(event\.key === "Escape"\)/);
  assert.match(sourceDialog, /if \(event\.key === "Tab"\)/);
  assert.match(sourceDialog, /window\.requestAnimationFrame\(\(\) => triggerRef\.current\?\.focus\(\)\)/);
  assert.match(sourceDialog, /role="dialog"/);
  assert.match(sourceDialog, /YouTube/);
  assert.match(sourceDialog, /youtube\.com\/channel/);
  assert.match(sourceDialog, /youtube\.com\/@/);
  assert.match(sourceDialog, /youtube\.com\/watch\?v=/);
  assert.match(sourceDialog, /youtu\.be\//);
  assert.match(sourceDialog, /小宇宙/);
  assert.match(sourceDialog, /xiaoyuzhoufm\.com\/podcast/);
  assert.match(sourceDialog, /xiaoyuzhoufm\.com\/episode/);
  assert.match(sourceDialog, /Any valid podcast RSS feed URL/);
  assert.doesNotMatch(sourceDialog, /Apple Podcasts|example\.com\/feed\.xml|MP3、M4A/);
  assert.match(sourceCss, /\.modal-card\.home-source-dialog\s*\{[^}]*width:\s*min\(512px, 100%\);[^}]*height:\s*min\(524px/);
  assert.match(sourceCss, /\.modal-card\.home-source-dialog\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);[^}]*grid-template-rows:\s*18px 424px;[^}]*gap:\s*32px;[^}]*padding:\s*24px/s);
  assert.match(sourceCss, /\.home-source-dialog-body\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0/s);
  assert.match(sourceCss, /\.home-source-url\s*\{[^}]*height:\s*22px;[^}]*box-sizing:\s*border-box;[^}]*font-size:\s*14px/s);
  assert.match(sourceCss, /@media \(max-width:\s*360px\)[\s\S]*\.modal-card\.home-source-dialog\s*\{[^}]*height:\s*min\(584px,[^}]*grid-template-rows:\s*18px 484px/s);
  assert.match(sourceCss, /\.home-source-dialog-close\s*\{[^}]*position:\s*absolute;[^}]*width:\s*16px;[^}]*height:\s*16px/s);
  assert.match(railsCss, /\.podwise-home-collection-rail,[\s\S]*overflow-x:\s*auto/s);
  assert.match(css, /\.podwise-home-section > header a\s*\{[^}]*width:\s*100%/s);
  assert.match(frameworkCss, /\.ui-reveal-card\s*\{[^}]*transition:\s*background-color var\(--ui-motion-fast\) var\(--ui-motion-standard-easing\)/s);
  assert.match(frameworkCss, /@media \(hover:\s*hover\) and \(pointer:\s*fine\)[\s\S]*\.ui-reveal-card:hover\s*\{[^}]*80%/s);
  assert.match(frameworkCss, /\.ui-reveal-card\.is-episode \.ui-reveal-card-chevron\s*\{[^}]*translate\(-8px, -50%\)/s);
  assert.doesNotMatch(css, /\.podwise-home-interactive-card\s*\{[^}]*transition:/s);
  assert.match(railsCss, /\.podwise-home-collection-card\s*\{[^}]*width:\s*256px;[^}]*box-sizing:\s*content-box;[^}]*padding:\s*4px/s);
  assert.match(railsCss, /\.podwise-home-collection-count\s*\{[^}]*translateX\(16px\);[^}]*var\(--ui-motion-fast\)/s);
  assert.match(railsCss, /\.podwise-home-podcast-rail\s*\{[^}]*gap:\s*16px;[^}]*margin-left:\s*-4px/s);
  assert.doesNotMatch(css, /\.podwise-home-(?:collection-rail|collection-card|collection-art|collection-count|podcast-rail|update-rail|recommendation-rail|popular|latest)/);
  assert.match(discoveryRailsCss, /\.podwise-home-update-rail img,[\s\S]*width:\s*80px;[^}]*height:\s*80px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-recommendation-rail\s*\{[^}]*height:\s*286px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-update-rail,\s*\.podwise-home-recommendation-rail\s*\{[^}]*grid-auto-flow:\s*column;[^}]*grid-auto-columns:\s*576px;[^}]*grid-template-rows:\s*repeat\(3, 88px\)/s);
  assert.match(discoveryRailsCss, /\.podwise-home-update-rail > a,\s*\.podwise-home-recommendation-rail > a\s*\{[^}]*width:\s*576px;[^}]*height:\s*88px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-body\s*\{[^}]*height:\s*auto/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-podcast-rail\s*\{[^}]*height:\s*190px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-column\s*\{[^}]*width:\s*576px;[^}]*flex:\s*0 0 576px;[^}]*gap:\s*8px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-card\s*\{[^}]*width:\s*576px;[^}]*height:\s*88px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-cover > img:first-child,[\s\S]*width:\s*80px;[^}]*height:\s*80px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-cover \.podwise-home-popular-badge\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-podcast-list\s*\{[^}]*height:\s*188px;[^}]*gap:\s*16px;[^}]*overflow-x:\s*auto/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-podcast-list > a\s*\{[^}]*width:\s*128px;[^}]*box-sizing:\s*content-box;[^}]*flex:\s*0 0 128px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-podcast-list img,[\s\S]*width:\s*128px;[^}]*height:\s*128px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-popular-podcast-list h3\s*\{[^}]*-webkit-line-clamp:\s*2;[^}]*font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-latest-rail\s*\{[^}]*height:\s*190px;[^}]*gap:\s*8px;[^}]*overflow-x:\s*auto;[^}]*padding:\s*0 20px 6px/s);
  assert.match(discoveryRailsCss, /\.podwise-home-latest-column\s*\{[^}]*width:\s*576px;[^}]*flex:\s*0 0 576px;[^}]*gap:\s*8px/s);
  assert.match(customizeCss, /\.podwise-home-customize-trigger\s*\{[^}]*height:\s*40px;[^}]*margin:\s*32px auto 0;[^}]*border-radius:\s*6px/s);
  assert.match(customizeCss, /\.podwise-home-customize-drawer\s*\{[^}]*width:\s*384px;[^}]*max-width:\s*80vw;[^}]*height:\s*100dvh;[^}]*padding:\s*calc\(24px \+ var\(--app-safe-top, 0px\)\) 24px calc\(24px \+ var\(--app-safe-bottom, 0px\)\)/s);
  assert.match(customizeCss, /\.podwise-home-customize-list\s*\{[^}]*gap:\s*16px/s);
  assert.match(customizeCss, /\.podwise-home-customize-row\.is-dragging\s*\{[^}]*opacity:\s*1/s);
  assert.doesNotMatch(customizeCss, /\.podwise-home-drag-overlay/);
  assert.match(customizeCss, /\.podwise-home-customize-drawer > footer\s*\{[^}]*margin-top:\s*0/s);
  assert.doesNotMatch(css, /\.podwise-home-(?:customize|drag|visibility)/);
  assert.match(addContentCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-page \.add-content-toolbar\s*\{[^}]*min-height:\s*96px;[^}]*flex-direction:\s*column-reverse;[^}]*flex-wrap:\s*nowrap/s);
  assert.match(addContentCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-page \.add-submit-button\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0/s);
  assert.match(sourceCss, /@media \(max-width:\s*600px\)[\s\S]*\.modal-card\.home-source-dialog\s*\{[^}]*width:\s*100%;[^}]*border-radius:\s*0/s);
  assert.match(addContentCss, /@media \(max-width:\s*360px\)[\s\S]*\.podwise-home-page \.supported-trigger\s*\{[^}]*top:\s*0/s);
  assert.doesNotMatch(css, /\.podwise-home-page \.(?:add-content-workbench|add-content-form|add-content-input-row|add-content-divider|add-content-toolbar(?:-primary|-divider)?|add-content-methods|add-mode-tabs|supported-trigger|upload-entry|add-submit-button|import-limit-field)|\.modal-(?:backdrop|card)\.home-source-dialog|\.home-source-/);
  assert.match(railsCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-collection-rail > article\s*\{[^}]*flex-basis:\s*232px/s);
  assert.match(railsCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-podcast-rail img,[\s\S]*width:\s*112px;[^}]*height:\s*112px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-update-rail,\s*\.podwise-home-recommendation-rail\s*\{[^}]*grid-auto-columns:\s*312px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-popular-column,[\s\S]*\.podwise-home-popular-card\s*\{[^}]*width:\s*312px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*900px\)[\s\S]*\.podwise-home-popular-podcast-list\s*\{[^}]*height:\s*172px;[^}]*gap:\s*8px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*900px\)[\s\S]*\.podwise-home-popular-podcast-list > a\s*\{[^}]*width:\s*112px;[^}]*flex-basis:\s*112px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*600px\)[\s\S]*\.podwise-home-latest-column\s*\{[^}]*width:\s*312px;[^}]*flex-basis:\s*312px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*360px\)[\s\S]*\.podwise-home-update-rail,\s*\.podwise-home-recommendation-rail\s*\{[^}]*grid-auto-columns:\s*256px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*360px\)[\s\S]*\.podwise-home-popular-column,[\s\S]*\.podwise-home-popular-card\s*\{[^}]*width:\s*256px/s);
  assert.match(discoveryRailsCss, /@media \(max-width:\s*360px\)[\s\S]*\.podwise-home-latest-column\s*\{[^}]*width:\s*256px;[^}]*flex-basis:\s*256px/s);
  assert.match(shell, /className="topbar-feedback" icon="feedback-share"/);
  assert.match(shell, /className="topbar-add-content" href="\/dashboard\/new" icon="plus"/);
  assert.match(labPackage, /"home-add-content-matrix": "node scripts\/home-add-content-matrix\.mjs"/);
  assert.match(labPackage, /"home-search-matrix": "node scripts\/home-search-matrix\.mjs"/);
  assert.match(labPackage, /"home-card-interaction-matrix": "node scripts\/home-card-interaction-matrix\.mjs"/);
  assert.match(matrix, /Home add-content matrix passed/);
  assert.match(matrix, /home-search-import/);
  assert.doesNotMatch(matrix, /locator\("\.add-mode-tabs button/);
  const searchMatrix = await readFile(new URL("../../../experiments/ui-reference-lab/scripts/home-search-matrix.mjs", import.meta.url), "utf8");
  assert.match(searchMatrix, /Home search matrix/);
  assert.match(searchMatrix, /home-search-import/);
  assert.match(searchMatrix, /horizontal overflow/);
  assert.match(searchMatrix, /lucide-link/);
  assert.match(searchMatrix, /gridDelta > 12/);
  assert.match(searchMatrix, /scrollHeight === pageVisual\.clientHeight/);
  assert.match(matrix, /phone-320/);
  assert.match(matrix, /Import via URL/);
  assert.match(matrix, /page\.keyboard\.press\("Escape"\)/);
  assert.match(cardMatrix, /Home card interaction matrix passed/);
  assert.match(cardMatrix, /phone-320/);
  assert.match(cardMatrix, /desktop-1440/);
  assert.match(cardMatrix, /touch-390/);
  assert.match(cardMatrix, /reduced-motion-1024/);
  assert.match(cardMatrix, /request\.method\(\) !== "GET"/);
  assert.match(cardMatrix, /page\.goBack/);
  assert.match(cardMatrix, /popular-episodes-index/);
  assert.match(cardMatrix, /installHomeRouteCssFixtureRoutes/);
  assert.match(cardMatrix, /fixture observed mutations/);
  assert.match(cardMatrix, /podwise-home-customize-drawer/);
  assert.match(cardMatrix, /page\.keyboard\.press\("Escape"\)/);
  assert.match(cardFixture, /pathname === "\/api\/discovery\/home"/);
  assert.match(cardFixture, /searchParams\.get\("sort"\) === "newest"/);
  assert.match(cardFixture, /record\.method !== "GET"/);
  assert.match(cardFixture, /audit\.externalRequests\.push/);
  assert.match(cardFixture, /Home route CSS matrix rejected GET/);
});
