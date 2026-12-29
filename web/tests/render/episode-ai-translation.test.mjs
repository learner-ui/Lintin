import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  readGlobalStyles,
  readPodwiseStyles,
  readPythonSources,
} from "../support/source-contract.mjs";

test("ships explicit whole-episode translation with persistent bilingual projections", async () => {
  const [workspaceSource, workspaceActions, workspaceContent, translationHook, dialog, translation, summary, keywords, highlights, transcript, dialogCss, alignmentCss, transcriptCss, apiSource, prompts, matrix, labPackage] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-actions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    Promise.all(["use-episode-translation-state.ts", "use-episode-translations.ts"].map(name => readFile(new URL(`../../app/dashboard/episodes/[id]/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["episode-translate-dialog.tsx", "episode-translation-options.tsx"].map(name => readFile(new URL("../../app/dashboard/episodes/[id]/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-translation.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-summary.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-keywords.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-highlights.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript-reader.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-export.css", import.meta.url), "utf8"),
    readPodwiseStyles(),
    readFile(new URL("../../app/episode-transcript.css", import.meta.url), "utf8"),
    readPythonSources("episodes/translation_api.py", "episodes/translation_service.py"),
    readFile(new URL("../../../src/podcast_news_lab/prompts/translation.py", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-translation-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${workspaceActions}\n${workspaceContent}`;

  assert.match(workspace, /useEpisodeTranslations\(\{/);
  assert.match(translationHook, /api<EpisodeTranslationRun\[]>\([\s\S]*`\/api\/episodes\/\$\{episodeId\}\/translations`/s);
  assert.match(translationHook, /const items = await ports\.list\(requestedEpisodeId, signal\)/);
  assert.match(translationHook, /api<EpisodeTranslationRun\[]>\([\s\S]*validateEpisodeTranslationList/);
  assert.match(translationHook, /const translate = useCallback\(async \(languageCode: string\)[\s\S]*ports\.translate\(requestedEpisodeId, languageCode, provider, controller\.signal\)/s);
  assert.match(translationHook, /translate: \(episodeId, languageCode, provider, signal\) => api<EpisodeTranslationRun>\([\s\S]*method:\s*"POST"/s);
  // Consent/model choice resolves before the optimistic RUNNING state; the Web binding stays synchronous.
  assert.match(translationHook, /const authorized = ports\.authorize\(languageCode, controller\.signal\);[\s\S]*if \(!provider\) \{[\s\S]*setTranslations\(\(items\) => replaceTranslationRun\(items, \{ \.\.\.current, status: "RUNNING"/s);
  // The shared state file (before the Web binding) never imports the HTTP client, so iOS can reuse it.
  assert.doesNotMatch(translationHook.split('import { useMemo } from "react";')[0], /import \{ api \}|lib\/api"/);
  assert.match(translationHook, /api<EpisodeTranslationRun>\([\s\S]*validateEpisodeTranslationResponse/);
  assert.match(translationHook, /if \(!current \|\| current\.status === "RUNNING"\) return/);
  assert.match(translationHook, /status:\s*"FAILED", error_message:\s*message/);
  assert.doesNotMatch(workspace.match(/const openTranslate = useCallback\([\s\S]*?\}, \[openTranslatePresence\]\);/)?.[0] || "", /api</);
  assert.match(translationHook, /pnlab-episode-translation:\$\{episodeId\}/);
  assert.match(translationHook, /setDisplayMode\("bilingual"\)/);
  assert.match(translationHook, /activeEpisodeIdRef\.current !== requestedEpisodeId/);
  assert.match(translationHook, /controller\.abort\(\)/);
  assert.match(translationHook, /if \(requestPending\) return/);
  assert.match(workspace, /episode-translation-code/);
  assert.match(translationHook, /zh-Hans/);
  assert.match(translationHook, /const hideTranslation = useCallback\(\(\) => \{[\s\S]*setActiveLanguageCode\(null\)/s);
  assert.match(workspace, /translation=\{activeTranslation\}/);
  assert.match(workspace, /translatedKeywords=\{activeTranslation\?\.keywords\}/);
  assert.match(workspace, /translatedHighlights=\{activeTranslation\?\.highlights\}/);
  const projection = await readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8");
  assert.match(projection, /translations: sentenceTranslations/);
  assert.match(workspace, /<WorkspaceTranscriptPanel\s+\{\.\.\.transcriptReaderProps\}/);
  assert.match(workspace, /<EpisodeShownotes title=\{detail\.title\} description=\{episode\.description\} descriptionHtml=\{episode\.description_html\} plainText=\{detail\.media\.kind === "youtube"\} duration=\{episode\.duration_seconds\} seek=\{seek\} text=\{text\} \/>/);
  assert.match(dialog, /正在翻译，可以安全关闭窗口/);
  assert.match(dialog, /aria-busy=\{running\}/);
  assert.match(dialog, /Ready/);
  assert.match(dialog, /Active/);
  assert.match(dialog, /square-check-big/);
  assert.doesNotMatch(dialog, /text\("显示翻译"|text\("Show Translation"/);
  assert.match(dialog, /Show Translation Only/);
  assert.match(translation, /projectedTranslationText/);
  assert.match(summary, /episode-translation-secondary-copy/);
  assert.match(keywords, /translatedKeywords/);
  assert.match(highlights, /episode-highlight-translation/);
  assert.match(transcript, /transcript-turn-translation/);
  assert.match(transcript, /translationMode !== "translation_only"/);
  assert.doesNotMatch(dialog, /episode-translate-progress|episode-translate-spinner/);
  assert.doesNotMatch(dialogCss, /\.episode-translate-(progress|spinner|running-notice)/);
  assert.match(alignmentCss, /\.episode-actions-right \.has-active-translation\s*\{[^}]*position:\s*relative[^}]*border-color:\s*var\(--accent-primary\)[^}]*background:/s);
  assert.match(alignmentCss, /\.episode-translation-code\s*\{[^}]*position:\s*absolute[^}]*left:\s*50%[^}]*top:\s*-10px[^}]*border:\s*1px solid var\(--accent-primary\)/s);
  assert.match(alignmentCss, /\.episode-highlight-translation\s*\{[^}]*border-left:\s*4px/s);
  assert.match(alignmentCss, /\.episode-translation-secondary-copy\s*\{[^}]*border-left:\s*4px/s);
  assert.match(alignmentCss, /\.episode-translation-only-copy\s*\{[^}]*border-left:\s*0;[^}]*padding-left:\s*0;[^}]*color:\s*inherit/s);
  assert.match(transcriptCss, /\.transcript-turn-translation\s*\{[^}]*border-left:\s*4px/s);
  assert.match(apiSource, /@router\.get\("\/api\/episodes\/\{episode_id\}\/translations"\)/);
  assert.match(apiSource, /@router\.post\("\/api\/episodes\/\{episode_id\}\/translations"\)/);
  assert.match(apiSource, /knowledge_and_complete_transcript_without_shownotes/);
  assert.match(prompts, /episode-translation-v1-whole-context/);
  assert.match(prompts, /whole_episode_context/);
  assert.match(labPackage, /"episode-translation-matrix": "node scripts\/episode-translation-matrix\.mjs"/);
  assert.match(matrix, /closing the dialog lost the running state/);
  assert.match(matrix, /translation-only Transcript lost timestamps/);
  assert.match(matrix, /Shownotes were incorrectly translated/);
  assert.match(matrix, /split Transcript lost translated copy/);
  assert.match(matrix, /time rail geometry/);
});

test("ships a real podcast mind map with graph and outline views", async () => {
  const [workspaceSource, workspaceContent, workspaceSidePanels, mindmap, mindmapModel, layout, css, alignmentCss, packageJson, labPackage, matrixFixture, matrix, canvasMatrix, splitMatrix, playerSplitMatrix, playerOverlayMatrix, mindmapViewPreference, workspaceNavigation, workspaceTabScroll, tabMemoryMatrix] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-side-panels.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PodcastMindmap.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/mindmap/mindmap-model.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readGlobalStyles(),
    readPodwiseStyles(),
    readFile(new URL("../../package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/mindmap-browser-fixture.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/mindmap-toolbar-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/mindmap-canvas-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-split-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-transcript-split-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-overlay-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../features/mindmap/mindmap-view-preference.ts", import.meta.url), "utf8"),
    Promise.all(["use-workspace-navigation.ts", "use-workspace-navigation-state.ts"].map(name => readFile(new URL(`../../app/dashboard/episodes/[id]/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace-tab-scroll.ts", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-tab-memory-matrix.mjs", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${workspaceContent}\n${workspaceSidePanels}`;

  assert.match(workspace, /<PodcastMindmap/);
  assert.match(workspace, /outline=\{displayedMindmapOutline\}/);
  assert.match(workspace, /transcriptSentences=\{detail\.sentences\}/);
  assert.match(workspace, /translationMode=\{effectiveTranslationMode\}/);
  assert.match(workspace, /<PodcastMindmap[\s\S]*?locate=\{locateTranscript\}/);
  assert.doesNotMatch(workspaceContent, /<PodcastMindmap[^>]*seek=/);
  assert.match(mindmap, /import\("markmap-view"\)/);
  assert.match(mindmap, /useState<ViewMode>\(\(\) =>/);
  assert.match(mindmap, /Crosshair, Download, ListTree, Maximize, Minimize, Workflow/);
  assert.match(mindmap, /Markmap\.create\(svg/);
  assert.match(mindmap, /autoFit:\s*false/);
  assert.match(mindmap, /duration:\s*window\.matchMedia/);
  assert.match(mindmap, /maxInitialScale:\s*1\.08/);
  assert.match(mindmap, /pan:\s*true/);
  assert.match(mindmap, /scrollForPan:\s*true/);
  assert.match(mindmap, /zoom:\s*true/);
  assert.match(mindmap, /lineWidth:\s*\(node\)/);
  assert.match(mindmap, /lineWidth:\s*\(node\)\s*=>\s*node\.state\.depth === 2 \? 4 : node\.state\.depth === 3 \? 2 : 1\.5/);
  assert.match(mindmap, /spacingHorizontal:\s*120/);
  assert.match(mindmap, /markmapStyle/);
  assert.match(mindmap, /mindmap-node-copy\{display:grid;grid-template-columns:auto minmax\(0,1fr\);column-gap:5px;width:max-content;max-width:620px;min-width:0/);
  assert.match(mindmap, /markmap-node\[data-depth="1"\]>line\{stroke-width:4px\}/);
  assert.match(mindmap, /markmap-node\[data-depth="2"\]>line\{stroke-width:2px\}/);
  assert.match(mindmap, /markmap-link\[data-depth="2"\]\{stroke-width:2px\}/);
  assert.match(mindmap, /mindmap-outline-label-line/);
  assert.match(mindmap, /is-translation/);
  assert.match(mindmap, /closest<HTMLElement>\("\[data-locate-seconds\]"\)/);
  assert.match(mindmap, /syncMindmapTimestampTargets/);
  assert.match(mindmap, /locateRef\.current\(timestamp, control\)/);
  assert.doesNotMatch(mindmap, /seekRef|playEpisode/);
  assert.doesNotMatch(mindmap, /OutlineCollapseRegion|mindmap-outline-collapse/);
  assert.match(mindmap, /hasChildren && !isCollapsed \? <MindmapBranches/);
  assert.match(mindmap, /className="mindmap-outline-branches" data-depth=\{depth\}/);
  assert.match(mindmapModel, /<button type="button" class="mindmap-node-time" data-locate-seconds=/);
  assert.match(mindmap, /className="mindmap-timestamp"[\s\S]*?data-locate-seconds=\{value\}/);
  assert.match(mindmap, /aria-expanded=\{!isCollapsed\}/);
  assert.match(mindmap, /mindmap-outline-toggle/);
  assert.match(mindmap, /instance\.fit\(\)/);
  assert.match(mindmap, /instanceRef\.current\.rescale\(next \/ current\)/);
  assert.match(mindmap, /setData\(graphDataFor\(displayMindmapRef\.current, mindmapTimeLabel, translationMode === "translation_only", nextExpanded\)\)/);
  assert.match(mindmap, /function graphDataFor\([\s\S]*?fullyExpanded \? withFoldCleared\(data\) : data/);
  assert.doesNotMatch(mindmap, /renderData\(nextRoot\)/);
  assert.doesNotMatch(mindmap, /withMarkmapFold/);
  assert.match(mindmap, /svg\.replaceChildren\(\)/);
  assert.match(mindmap, /ResizeObserver/);
  // Reference (real pointer clicks): Outline and the other tabs unmount the
  // SVG; returning mounts a fresh one and replays the reveal, while fullscreen
  // keeps the instance and never re-fits. `mode` therefore gates creation AND
  // teardown, the whole fixed stage is conditionally mounted (a reused SVG
  // keeps d3-zoom's `__zoom` and would fit from the final transform to itself),
  // and no graphActivated keep-alive latch may come back.
  assert.doesNotMatch(mindmap, /graphActivated/);
  assert.match(mindmap, /if \(!svgRef\.current \|\| !nodes\.length \|\| mode !== "graph"\) return;/);
  assert.match(mindmap, /\}, \[mode, nodes\.length, signature, translationMode\]\);/);
  assert.match(mindmap, /data-view=\{mode\}/);
  assert.match(mindmap, /\{mode === "graph" \? <div className="podcast-mindmap-stage">/);
  assert.doesNotMatch(mindmap, /className="podcast-mindmap-stage" hidden=/);
  assert.match(mindmap, /\{mode === "graph" \? <div className="mindmap-toolbar-trailing">[\s\S]*?<button ref=\{fullscreenButtonRef\}[\s\S]*?<\/div> : null\}/);
  assert.match(mindmap, /hasFittedRef\.current = false;/);
  assert.match(mindmap, /if \(!instance \|\| disposed \|\| hasFittedRef\.current\) return;/);
  assert.doesNotMatch(mindmap, /requestAnimationFrame\(fitGraph\)/);
  assert.doesNotMatch(mindmap, /if \(nextMode === "outline"\) setGraphFitReady\(false\)/);
  // Graph/Outline is one global remembered preference.
  assert.match(mindmap, /resolveInitialMindmapView\(/);
  assert.match(mindmap, /writeMindmapViewPreference\(window\.localStorage, nextMode\)/);
  assert.match(mindmapViewPreference, /MINDMAP_VIEW_PREFERENCE_KEY = "pnlab-mindmap-view"/);
  assert.match(packageJson, /"test:mindmap-view-preference"/);
  assert.match(packageJson, /"test:workspace-tab-scroll"/);
  // Per-tab scroll memory: capture before commit, restore with the reference rule, never let the router reset the page.
  assert.match(workspaceNavigation, /onBeforeTabChange\?\.\(effectiveWorkspaceTab, value\);/);
  assert.match(workspaceNavigation, /router\.replace\(`\$\{url\.pathname\}\$\{url\.search\}`, \{ scroll: false \}\);\s*\n\s*\}, \[effectiveWorkspaceTab, getActiveTime, initialActiveTime, onBeforeTabChange, router, readURL\]\);/);
  assert.doesNotMatch(workspaceNavigation, /router\.replace\(`\$\{url\.pathname\}\$\{url\.search\}`\);/);
  assert.match(workspaceSource, /useWorkspaceTabScrollMemory\(\{\s*effectiveWorkspaceTab,\s*getScrollTarget: getWorkspaceScrollTarget,\s*stickyNavRef,\s*\}\)/);
  assert.match(workspaceSource, /onBeforeTabChange: rememberTabScroll/);
  assert.match(workspaceTabScroll, /return clamp\(current >= threshold \? Math\.max\(saved, threshold\) : saved\);/);
  assert.match(workspaceTabScroll, /if \(!saved \|\| saved <= 0\) return clamp\(Math\.min\(current, threshold\)\);/);
  assert.match(workspaceTabScroll, /const content = nav\.nextElementSibling/);
  assert.match(tabMemoryMatrix, /C2 Mindmap@S-25 -> Summary\(no memory\)/);
  assert.match(tabMemoryMatrix, /X2 Mindmap@S\+35 -> Summary\(saved 30\)/);
  assert.match(tabMemoryMatrix, /a tab switch reset the page to the top/);
  assert.match(labPackage, /"episode-tab-memory-matrix": "node scripts\/episode-tab-memory-matrix\.mjs"/);
  // The reveal must animate: settle twice, then fit exactly once, and never
  // reintroduce the "drawing" placeholder copy the reference does not have.
  // Leaving Graph mid-setup detaches the SVG: the fit must be skipped once disposed.
  assert.match(mindmap, /await waitForMarkmapLayout\(svg\);\s*\n\s*await waitForMarkmapLayout\(svg\);\s*\n(?:\s*\/\/[^\n]*\n)*\s*if \(disposed\) return;\s*\n\s*await instance\.fit\(\);/);
  assert.equal((mindmap.match(/await waitForMarkmapLayout\(svg\);\s*\n\s*if \(cancelled \|\| !svg\.isConnected\) return;\s*\n\s*await instance\.fit\(\);/g) || []).length, 2);
  assert.doesNotMatch(mindmap, /正在绘制导图|Drawing mind map/);
  assert.match(mindmap, /matches \? 0 : 500/);
  assert.doesNotMatch(mindmap + mindmapModel, /buildEvidenceHierarchy/);
  assert.match(mindmap, /features\/mindmap\/mindmap-model/);
  assert.doesNotMatch(mindmap + mindmapModel, /resolveTranscriptSectionEvidence|resolveEvidence|bestSourceIndex|resolvedStartSeconds/);
  assert.match(mindmapModel, /node.kind === "chapter"/);
  assert.doesNotMatch(`${mindmap}\n${mindmapModel}`, /legacyGroupTitle|和牛|Google\|DeepMind|商业动态与市场观察|深度主题与商业逻辑/);
  assert.match(mindmap, /function MindmapBranches/);
  assert.match(mindmap, /mindmap-outline-child-rail/);
  assert.match(mindmap, /mindmap-outline-node-clip/);
  assert.match(mindmap, /zIndex:\s*-\(index \+ 1\)/);
  assert.match(mindmap, /className="mindmap-outline-node-label"[\s\S]*?aria-expanded=\{!isCollapsed\}[\s\S]*?onClick=\{\(\) => toggleNode\(key\)\}/);
  assert.match(mindmap, /hasChildren \? <button[\s\S]*?className="mindmap-outline-toggle mindmap-outline-marker"[\s\S]*?aria-expanded=\{!isCollapsed\}[\s\S]*?onClick=\{\(\) => toggleNode\(key\)\}/);
  assert.match(mindmap, /<span className="mindmap-outline-node-label">/);
  assert.doesNotMatch(mindmap, /hasChildren \? toggleNode\(key\) : seek\(timestamp\)|seek\(timestamp\)/);
  assert.match(mindmap, /toMarkmapData/);
  assert.match(mindmapModel, /export function toMarkmapNode/);
  assert.doesNotMatch(mindmap, /function buildEvidenceHierarchy|function toMarkmapNode|function textTokens/);
  assert.match(mindmap, /readMarkmapScale/);
  assert.match(mindmapModel, /children: \(node.children \|\| \[\]\).map/);
  assert.match(mindmapModel, /graphCategory10/);
  assert.match(mindmapModel, /graphRootColor/);
  assert.match(mindmapModel, /export function mindmapTimeLabel/);
  assert.match(mindmap, /graphDataFor\(displayMindmapRef\.current, mindmapTimeLabel, translationMode === "translation_only", graphExpandedRef\.current\)/);
  assert.match(mindmap, /const data = toMarkmapData\(mindmap, timeLabel, true, translationOnly\)/);
  assert.match(mindmap, /toMarkdown\(displayMindmap, text\("思维导图", "Mind map"\), mindmapTimeLabel\)/);
  assert.doesNotMatch(mindmap, /import \{ timeLabel \} from "\.\.\/lib\/api"/);
  assert.match(mindmapModel, /fold: expanded \? \(hasChildren && contentDepth >= 1 \? 1 : 0\) : 2/);
  assert.match(mindmapModel, /contentDepth \+ \(node\.kind === "group" \? 0 : 1\)/);
  assert.match(mindmapModel, /if \(depth >= 1 && node\.children\?\.length\) keys\.add\(key\);/);
  assert.doesNotMatch(mindmapModel, /if \(depth > 1 && node\.children\?\.length\) keys\.add\(key\);/);
  assert.match(mindmap, /podcast-mindmap-outline/);
  assert.match(mindmap, /mindmap-graph-controls/);
  assert.match(mindmap, /mindmap-toolbar-trailing/);
  assert.match(mindmap, /mindmap-toggle-recursive/);
  assert.match(mindmap, /mindmap-fullscreen-toggle/);
  assert.match(mindmap, /data-zoom=\{zoom\.toFixed\(2\)\}/);
  // The SVG only exists in graph mode now, so busy no longer needs the mode guard.
  assert.match(mindmap, /aria-busy=\{!ready \|\| !graphFitReady\}/);
  assert.match(mindmap, /function waitForMarkmapLayout/);
  assert.match(mindmap, /foreign\.every/);
  assert.match(mindmap, /function syncGraphInteractionSemantics/);
  assert.match(mindmap, /mindmap-node-hit-layer/);
  assert.match(mindmap, /mindmap-node-hit-target/);
  assert.match(mindmap, /refreshingHiddenLayout/);
  assert.doesNotMatch(mindmap, />☷<|>⌘<|>↓\s|>＋<|>−<|>⛶<|>⌑</);
  assert.match(mindmap, /点击时间定位图标打开逐字稿/);
  assert.doesNotMatch(mindmap, /点击带时间的主题跳转播放/);
  assert.doesNotMatch(layout, /simple-mind-map/);
  assert.match(packageJson, /"markmap-view"/);
  assert.doesNotMatch(packageJson, /"simple-mind-map"/);
  assert.match(alignmentCss, /\.podcast-mindmap\s*\{[^}]*--mindmap-safe-area-y:\s*calc\(var\(--app-safe-top, 0px\) \+ var\(--app-safe-bottom, 0px\)\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.podcast-mindmap-stage\s*\{[^}]*height:\s*calc\(100vh - 11\.75rem - var\(--mindmap-safe-area-y\)\);[^}]*height:\s*calc\(100dvh - 11\.75rem - var\(--mindmap-safe-area-y\)\);[^}]*min-height:\s*0/s);
  assert.match(alignmentCss, /@media \(min-width:\s*1024px\)[\s\S]*?\.podcast-mindmap \.podcast-mindmap-stage\s*\{[^}]*height:\s*calc\(100vh - 24\.75rem - var\(--mindmap-safe-area-y\)\);[^}]*height:\s*calc\(100dvh - 24\.75rem - var\(--mindmap-safe-area-y\)\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.podcast-mindmap-graph\s*\{[^}]*height:\s*100%;[^}]*min-height:\s*0/s);
  assert.match(alignmentCss, /\.workspace-content-mindmap\s*\{[^}]*--mindmap-pane-background:\s*var\(--surface-canvas\);[^}]*width:\s*100%;[^}]*padding:\s*16px 14px 0;[^}]*background:\s*var\(--mindmap-pane-background\)/s);
  assert.match(alignmentCss, /html\[data-theme="dark"\] \.workspace-content-mindmap\s*\{[^}]*--mindmap-pane-background:\s*rgb\(17 16 24\)/s);
  assert.match(alignmentCss, /\.episode-workspace:has\(> \.workspace-content-mindmap\)\s*\{[^}]*background:\s*var\(--surface-canvas\)/s);
  assert.match(alignmentCss, /html\[data-theme="dark"\] \.episode-workspace:has\(> \.workspace-content-mindmap\)\s*\{[^}]*background:\s*rgb\(17 16 24\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap\s*\{[^}]*--mindmap-canvas-background:\s*var\(--mindmap-pane-background, var\(--surface-canvas\)\);[^}]*background:\s*transparent/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-view-switch\s*\{[^}]*width:\s*88px[^}]*height:\s*40px/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-download\s*\{[^}]*width:\s*40px[^}]*height:\s*40px/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-graph-controls\s*\{[^}]*border-radius:\s*999px/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-fullscreen-toggle\s*\{[^}]*width:\s*34px[^}]*height:\s*34px/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-hint\s*\{[^}]*clip-path:\s*inset\(50%\)/s);
  assert.match(alignmentCss, /@media \(max-width: 360px\)[\s\S]*\.podcast-mindmap \.mindmap-graph-controls \.mindmap-zoom-in\s*\{\s*display:\s*none/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.podcast-mindmap-stage\s*\{[^}]*background:\s*var\(--surface-canvas\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.podcast-mindmap-graph\s*\{[^}]*background:\s*var\(--surface-canvas\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.podcast-mindmap-outline\s*\{[^}]*min-height:\s*0;[^}]*background:\s*transparent/s);
  assert.match(labPackage, /"mindmap-toolbar-matrix": "node scripts\/mindmap-toolbar-matrix\.mjs"/);
  assert.match(labPackage, /"mindmap-canvas-matrix": "node scripts\/mindmap-canvas-matrix\.mjs"/);
  assert.match(labPackage, /"episode-split-matrix": "node scripts\/episode-split-matrix\.mjs"/);
  assert.match(matrixFixture, /installMindmapFixtureRoutes/);
  assert.match(matrixFixture, /method !== "GET" && method !== "HEAD"/);
  assert.match(matrixFixture, /route\.abort\("blockedbyclient"\)/);
  assert.doesNotMatch(matrixFixture, /fetch\(|method:\s*"POST"/);
  assert.match(matrix, /installMindmapFixtureRoutes\(page\)/);
  assert.match(canvasMatrix, /installMindmapFixtureRoutes\(page\)/);
  assert.match(splitMatrix, /installMindmapFixtureRoutes\(page\)/);
  assert.doesNotMatch(`${matrix}\n${canvasMatrix}\n${splitMatrix}`, /resolveEpisode|fetchJson|UI_LAB_EPISODE_ID/);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440/s);
  assert.match(matrix, /pointer-down feedback/);
  assert.match(matrix, /waitForEvent\("download"/);
  assert.match(matrix, /keyboard\.press\("Escape"\)/);
  assert.match(matrix, /Fullscreen remains mounted in Outline view/);
  assert.match(matrix, /the fixed Graph canvas remains mounted in Outline view/);
  assert.match(matrix, /Outline still paints an independent canvas/);
  assert.match(canvasMatrix, /Continuous canvas drag/);
  assert.match(canvasMatrix, /hasTouch:\s*true/);
  assert.match(canvasMatrix, /Input\.dispatchTouchEvent/);
  assert.match(canvasMatrix, /Touch canvas drag/);
  assert.match(canvasMatrix, /Recursive expand recreated the SVG/);
  assert.match(canvasMatrix, /Recursive expand did not reveal more nodes/);
  assert.match(canvasMatrix, /Recursive collapse did not restore the initial view/);
  assert.match(canvasMatrix, /Graph exposes no empty canvas point to pan from/);
  assert.match(canvasMatrix, /Fullscreen entry moved the diagram/);
  assert.match(canvasMatrix, /Outline still keeps the Graph SVG mounted/);
  assert.match(canvasMatrix, /Returning to Graph reused the previous SVG node/);
  assert.match(canvasMatrix, /Returning to Graph flashed the loading placeholder/);
  assert.match(canvasMatrix, /reveal did not start from identity/);
  assert.match(canvasMatrix, /is outside the reference's ~500ms transition/);
  assert.match(canvasMatrix, /Returning to the Mindmap tab forgot the Outline choice/);
  assert.match(canvasMatrix, /Reload forgot the Outline choice/);
  assert.match(canvasMatrix, /Outline expandable direct children do not start collapsed/);
  assert.match(canvasMatrix, /Outline renders a descendant list beyond the default second visual level/);
  assert.match(canvasMatrix, /directCollapsedCount !== disclosure\.directExpandableCount/);
  assert.match(canvasMatrix, /split Mindmap content surface does not reach both main-pane edges/);
  assert.match(canvasMatrix, /split Outline retains Graph-only DOM/);
  assert.match(canvasMatrix, /Outline still paints an independent canvas/);
  assert.doesNotMatch(canvasMatrix, /reusing the mounted instance/);
  assert.doesNotMatch(canvasMatrix, /Fullscreen Fit left the graph in a shallow or off-centre strip/);
  assert.match(canvasMatrix, /\.markmap-node/);
  assert.match(canvasMatrix, /\.markmap-foreign/);
  assert.match(canvasMatrix, /scale\\\(\(\[-\+\\d\.eE\]\+\)\\\)/);
  assert.match(canvasMatrix, /Outline horizontal overflow/);
  assert.match(splitMatrix, /desktop action rail is not Play \+ More/);
  assert.match(splitMatrix, /mainTranscriptCount/);
  assert.match(splitMatrix, /invalid split URL mounted duplicate Transcript readers/);
  assert.match(splitMatrix, /invalid split URL retained tab=transcript/);
  assert.match(splitMatrix, /activeStyle\.background\.startsWith\("oklab\("\)/);
  assert.match(splitMatrix, /activeExpanded !== "true"/);
  assert.match(playerSplitMatrix, /const player = document\.querySelector\("\.global-player"\)/);
  assert.match(playerSplitMatrix, /state\.playerGap = playerGap/);
  assert.match(playerSplitMatrix, /Transcript navigation did not settle to the compact player/);
  assert.match(playerSplitMatrix, /Math\.abs\(playerGap - 8\) > 1/);
  assert.match(playerSplitMatrix, /viewControls/);
  assert.match(playerSplitMatrix, /viewControlGroup/);
  assert.match(playerSplitMatrix, /contentTabs/);
  assert.match(playerSplitMatrix, /restored layout group did not expand to 104x36/);
  assert.match(playerSplitMatrix, /restored content tabs are incomplete or out of order/);
  assert.match(playerSplitMatrix, /function assertPrimaryActionRail/);
  assert.match(playerSplitMatrix, /split before close/);
  assert.match(playerSplitMatrix, /immediate close/);
  assert.match(playerSplitMatrix, /settled close/);
  assert.match(playerSplitMatrix, /episode-action-next/);
  assert.match(playerSplitMatrix, /episode-action-list/);
  assert.match(playerSplitMatrix, /repeated close retained split state/);
  assert.match(playerSplitMatrix, /single-column control did not become active immediately after close/);
  assert.match(playerSplitMatrix, /single-column control is not active after close/);
  assert.match(playerOverlayMatrix, /player-hover: compact surface did not rise to 58px/);
  assert.match(playerOverlayMatrix, /player-hover-leave: compact surface did not restore its default rect/);
  assert.match(playerSplitMatrix, /document\.elementsFromPoint\(x, y\)/);
  assert.match(playerSplitMatrix, /layerHits\?\.cardBottom/);
  assert.match(splitMatrix, /wide split panes are not balanced/);
  assert.match(splitMatrix, /wide desktop shell does not match the observed Podwise 176\/151px geometry/);
  assert.match(splitMatrix, /wide split seam\/right safe edge do not match the observed 8px Podwise geometry/);
  assert.match(splitMatrix, /complete two-column SVG structure/);
  assert.match(splitMatrix, /still a text fallback/);
  assert.match(splitMatrix, /compact split panel is not fixed overlay/);
  assert.match(workspace, /<LiveTranscriptReader \{\.\.\.readerProps\} variant="panel" \/>/);
  assert.doesNotMatch(workspace, /workspace-pane-tools/);
  assert.match(alignmentCss, /Podwise only compacts the desktop primary rail while the Episode/);
  assert.match(alignmentCss, /@media \(min-width:\s*1024px\)[\s\S]*?\.episode-layout\.is-split \.episode-actions \.episode-queue-actions,[\s\S]*?\.episode-layout\.is-split \.episode-actions \.episode-action-complete,[\s\S]*?\.episode-layout\.is-split \.episode-actions \.episode-action-star,[\s\S]*?\.episode-layout\.is-split \.episode-actions \.episode-action-list\s*\{[^}]*display:\s*none/s);
  assert.doesNotMatch(alignmentCss, /@media \(min-width:\s*1024px\)[\s\S]*?\n\s*\.episode-actions \.episode-queue-actions,[\s\S]*?\.episode-actions \.episode-action-list\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.podcast-mindmap-outline\s*\{/);
  assert.match(css, /\.mindmap-outline-toggle\s*\{/);
  assert.doesNotMatch(css, /\.podcast-mindmap-outline > ol > li::before/);
  assert.match(css, /\.mindmap-outline-branches > li\s*\{[^}]*padding-left:\s*24px/s);
  assert.match(css, /\.mindmap-outline-branches > li::before\s*\{[^}]*left:\s*-38px;[^}]*width:\s*49px/s);
  assert.match(css, /\.mindmap-outline-branches \.mindmap-outline-branches\s*\{[^}]*margin:\s*4px 0 2px -13px/s);
  assert.match(css, /\.mindmap-outline-branches \.mindmap-outline-branches > li::before\s*\{[^}]*left:\s*-28px;[^}]*width:\s*39px/s);
  assert.match(css, /\.mindmap-outline-branches > li\.has-children::after/);
  assert.match(css, /\.mindmap-outline-branches > li\.has-children::after\s*\{[^}]*left:\s*7\.5px;[^}]*top:\s*calc\(\.8rem - 3px\)/s);
  assert.match(css, /\.mindmap-outline-branches > li\.has-children::before\s*\{[^}]*width:\s*50\.5px/s);
  assert.match(css, /\.mindmap-outline-branches \.mindmap-outline-branches > li\.has-children::before\s*\{[^}]*width:\s*40\.5px/s);
  assert.match(css, /\.mindmap-outline-rail-cap\s*\{[^}]*left:\s*-38px;[^}]*bottom:\s*0/s);
  assert.match(css, /\.mindmap-outline-node-label\s*\{[^}]*font-weight:\s*400/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.podcast-mindmap-outline\s*\{[^}]*width:\s*min\(672px, calc\(100% - 4px\)\)[^}]*padding:\s*48px 0 0/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-marker,[\s\S]*?width:\s*12px[^}]*height:\s*12px/s);
  assert.match(alignmentCss, /\.podcast-mindmap-outline > ol > li\.collapsed[\s\S]*?\.mindmap-outline-marker\s*\{[^}]*background:\s*var\(--branch-color\)/s);
  assert.match(alignmentCss, /\.mindmap-outline-branches > li\.has-children:not\(\.is-collapsed\)[\s\S]*?\.mindmap-outline-marker\s*\{[^}]*background:\s*var\(--mindmap-outline-background\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-child-rail\s*\{[^}]*left:\s*8px;[^}]*top:\s*-9984px;[^}]*width:\s*10px;[^}]*height:\s*10000px;[^}]*border-bottom:\s*4px[^}]*border-left:\s*4px[^}]*box-shadow:\s*0 0 0 2px var\(--mindmap-outline-background\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-node-clip\s*\{[^}]*overflow:\s*hidden/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-marker-spacer\s*\{[^}]*height:\s*8px;[^}]*background:\s*var\(--mindmap-outline-background\)/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-branches::before,[\s\S]*?\.podcast-mindmap \.mindmap-outline-branches > li::after\s*\{[^}]*content:\s*none\s*!important;[^}]*display:\s*none\s*!important/s);
  assert.doesNotMatch(alignmentCss, /\.podcast-mindmap \.mindmap-outline-branches > li:not\(:last-child\)::after/);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-node-label\s*\{[^}]*font-family:\s*var\(--font-ui\);[^}]*font-size:\s*18px;[^}]*font-weight:\s*400;[^}]*line-height:\s*28px/s);
  assert.match(alignmentCss, /@media \(min-width:\s*640px\) and \(max-width:\s*1023px\)[\s\S]*?\.podcast-mindmap \.podcast-mindmap-outline\s*\{[^}]*width:\s*calc\(100% - 8px\)/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.podcast-mindmap \.mindmap-outline-row,[\s\S]*?min-height:\s*24px;[\s\S]*?\.podcast-mindmap \.mindmap-outline-marker-spacer\s*\{[^}]*flex-basis:\s*8px;[^}]*height:\s*8px;[\s\S]*?\.podcast-mindmap \.mindmap-outline-node-label,[\s\S]*?font-size:\s*16px;[^}]*line-height:\s*24px/s);
  assert.match(alignmentCss, /@media \(min-width:\s*1024px\)[\s\S]*?\.podcast-mindmap \.mindmap-outline-child-shell\s*\{[^}]*padding-left:\s*16px;[\s\S]*?\.podcast-mindmap \.mindmap-outline-child-rail\s*\{[^}]*width:\s*14px/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-timestamp\s*\{[^}]*border-radius:\s*9999px;[^}]*padding:\s*0 4px;[^}]*font:\s*400 14px\/20px "Roboto Mono"/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-topic\s*\{[^}]*gap:\s*5\.0625px/s);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-timestamp svg\s*\{[^}]*width:\s*14\.5859375px;[^}]*transform:\s*translateY\(1\.5px\)/s);
  assert.match(alignmentCss, /@media \(max-width:\s*1023px\)[\s\S]*?\.mindmap-outline-topic:has\(> \.mindmap-timestamp\)\s*\{[^}]*display:\s*flow-root;[\s\S]*?> \.mindmap-timestamp\s*\{[^}]*float:\s*left;[^}]*margin:\s*2px 4\.5px 0 0;[\s\S]*?> button\.mindmap-outline-node-label\s*\{[^}]*display:\s*contents;[\s\S]*?\.mindmap-timestamp svg\s*\{[^}]*transform:\s*translateY\(\.5px\)/s);
  assert.doesNotMatch(alignmentCss, /\.podcast-mindmap \.mindmap-outline-collapse/);
  assert.match(alignmentCss, /\.mindmap-outline-branches > li:not\(\.has-children\)[\s\S]*?\.mindmap-outline-marker-column\s*\{[^}]*flex-basis:\s*12px;[^}]*width:\s*12px;[^}]*height:\s*16px/s);
  assert.match(alignmentCss, /\.mindmap-outline-branches > li:not\(\.has-children\)[\s\S]*?\.mindmap-outline-marker\s*\{[^}]*flex-basis:\s*4px;[^}]*width:\s*4px;[^}]*height:\s*4px;[^}]*border:\s*0/s);
  assert.match(alignmentCss, /--mindmap-text-primary:\s*rgb\(52 48 61\)/);
  assert.match(alignmentCss, /--mindmap-text-muted:\s*rgb\(104 100 114\)/);
  assert.match(alignmentCss, /--mindmap-time-background:\s*rgb\(246 243 236 \/ 80%\)/);
  assert.match(alignmentCss, /\.podcast-mindmap \.mindmap-outline-row\.is-interactive:hover \.mindmap-outline-marker\s*\{[^}]*outline:\s*3px solid color-mix\(in srgb, var\(--node-color, var\(--branch-color\)\) 60%, transparent\)/s);
  assert.match(mindmap, /<Crosshair aria-hidden="true" \/>/);
  assert.match(mindmap, /mindmap-node-time\{[^}]*border-radius:9999px;[^}]*padding:0 4px;[^}]*font:300 14px\/20px "Roboto Mono"/s);
});
