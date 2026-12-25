import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  readPodwiseStyles,
  readPythonSources,
} from "../support/source-contract.mjs";

test("ships the Podwise-aligned episode Add to List workflow with real list assignment", async () => {
  const [workspaceSource, workspaceActions, dialog, rootLayout, css] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-actions.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-add-to-list-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-add-to-list.css", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${workspaceActions}`;
  assert.match(workspace, /EpisodeAddToListDialog/);
  assert.doesNotMatch(workspaceSource, /\/api\/lists|\/api\/highlights|\/api\/clips/);
  assert.match(workspace, /\/api\/lists\/\$\{list\.id\}\/episodes\/\$\{episodeId\}/);
  assert.match(workspace, /method:\s*"POST"/);
  assert.match(workspace, /closeListPicker/);
  assert.doesNotMatch(workspace, /className="list-picker"/);
  assert.match(dialog, /Organize content into lists/);
  assert.match(dialog, /Create List/);
  assert.match(dialog, /No list/);
  assert.match(dialog, /useBackdropDismiss/);
  assert.match(dialog, /onCancel=/);
  assert.match(dialog, /<ListEditor/);
  assert.match(dialog, /showModal/);
  assert.match(dialog, /listTriggerRef|episode-list-create-trigger/);
  assert.match(rootLayout, /import "\.\/episode-add-to-list\.css"/);
  assert.match(css, /\.episode-list-dialog\s*\{[^}]*width:\s*min\(512px[^}]*min-height:\s*429px[^}]*border-radius:\s*8px/s);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*\.episode-list-dialog\s*\{[^}]*width:\s*100%[^}]*min-height:\s*413px[^}]*border-radius:\s*0/s);
  assert.match(css, /\.episode-list-confirm[^}]*height:\s*40px/s);
});

test("ships a reference-aligned export dialog backed by real local files", async () => {
  const [workspace, dialog, icons, css, episodeLayout] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    Promise.all(["episode-export-dialog.tsx", "episode-export-dialog-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/episodes/[id]/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-export-icon.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-export.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/layout.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(workspace, /<EpisodeExportDialog/);
  assert.match(dialog, /Notion[\s\S]*Reader[\s\S]*Obsidian[\s\S]*Logseq[\s\S]*Markdown[\s\S]*PDF[\s\S]*Xmind[\s\S]*SRT/s);
  assert.match(dialog, /port\.exportFile\(episodeId, option\.kind\)/);
  assert.match(dialog, /await fetch\(exportUrl\(episodeId, kind\)/);
  assert.match(dialog, /URL\.createObjectURL/);
  assert.match(dialog, /document\.createElement\("a"\)/);
  assert.match(dialog, /export is unavailable/);
  assert.match(dialog, /window\.print\(\)/);
  assert.match(dialog, /Nothing was sent or generated/);
  assert.doesNotMatch(dialog, /<small>DEMO<\/small>|reference-only entries/);
  assert.match(icons, /episode-export-brand-icon/);
  assert.match(icons, /episode-export-xmind/);
  assert.doesNotMatch(dialog, /oauth|\/api\/notion|\/api\/readwise/i);
  assert.match(css, /width: min\(512px, 100%\)/);
  assert.match(css, /min-height: 382px/);
  assert.match(css, /grid-template-columns: repeat\(2/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*border-radius: 0/s);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.episode-export-dialog\s*\{[^}]*min-height:\s*370px/s);
  assert.match(dialog, /import "\.\.\/\.\.\/\.\.\/episode-export\.css"/);
  assert.doesNotMatch(episodeLayout, /episode-export\.css/);
});

test("keeps Episode-only styles in the nested route owner with an isolated equivalence matrix", async () => {
  const [rootLayout, episodeLayout, fixture, matrix, labPackage] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-route-css-fixture.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-route-css-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  assert.match(rootLayout, /episode-add-to-list\.css/);
  assert.doesNotMatch(rootLayout, /episode-(?:export|unprocessed|workspace-loading)\.css/);
  assert.doesNotMatch(episodeLayout, /episode-add-to-list\.css/);
  assert.match(
    episodeLayout,
    /episode-unprocessed\.css[\s\S]*episode-workspace-loading\.css[\s\S]*episode-transcript\.css[\s\S]*episode-chat\.css/,
  );
  assert.match(fixture, /record\.method !== "GET"/);
  assert.match(fixture, /audit\.mutations\.push\(record\)/);
  assert.match(fixture, /audit\.externalRequests\.push\(record\)/);
  assert.match(fixture, /return new Promise\(\(\) => \{\}\)/);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-1440[\s\S]*desktop-1440-reduced/);
  assert.match(matrix, /unprocessed state leaked locked knowledge actions/);
  assert.match(matrix, /Escape did not restore trigger focus/);
  assert.match(matrix, /mutation request escaped fixture/);
  assert.match(matrix, /external request escaped fixture/);
  assert.match(labPackage, /"episode-route-css-matrix": "node scripts\/episode-route-css-matrix\.mjs"/);
});

test("ships the complete Podwise-aligned episode action interaction lifecycle", async () => {
  const [workspaceSource, workspaceActions, workspaceOverlays, translationHook, presence, exportDialog, translateDialog, alignmentCss, dialogCss, frameworkCss, matrix, hoverMatrix, labPackage] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-actions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-overlays.ts", import.meta.url), "utf8"),
    Promise.all(["use-episode-translation-state.ts", "use-episode-translations.ts"].map(name => readFile(new URL(`../../app/dashboard/episodes/[id]/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/use-timed-presence.ts", import.meta.url), "utf8"),
    Promise.all(["episode-export-dialog.tsx", "episode-export-dialog-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/episodes/[id]/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["episode-translate-dialog.tsx", "episode-translation-options.tsx"].map(name => readFile(new URL("../../app/dashboard/episodes/[id]/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readPodwiseStyles(),
    readFile(new URL("../../app/episode-export.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-action-interaction-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-hero-hover-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${workspaceActions}\n${workspaceOverlays}`;

  assert.match(workspaceOverlays, /useTimedPresence\(150\)/);
  assert.match(workspaceOverlays, /useTimedPresence\(200\)/);
  assert.doesNotMatch(workspaceSource, /useTimedPresence/);
  assert.match(workspaceOverlays, /window\.addEventListener\("pointerdown", closeOnOutsidePointer\)/);
  assert.match(workspaceOverlays, /window\.addEventListener\("keydown", closeToolsOnEscape\)/);
  assert.match(workspace, /data-state=\{morePresence === "open" \? "open" : "closed"\}/);
  assert.match(workspace, /closeMoreMenu\(true\)/);
  assert.match(workspace, /moreTriggerRef\.current\?\.focus\(\)/);
  assert.match(workspace, /exportTriggerRef\.current\?\.focus\(\)/);
  assert.match(workspace, /translateTriggerRef\.current\?\.focus\(\)/);
  assert.match(workspace, /<EpisodeTranslateDialog/);
  assert.match(presence, /export type TimedPresenceState = "unmounted" \| "open" \| "closed"/);
  assert.match(presence, /updateState\("closed"\)/);
  assert.match(presence, /window\.setTimeout\(\(\) => \{[\s\S]*updateState\("unmounted"\)/s);
  assert.match(presence, /useEffect\(\(\) => clearCloseTimer/);

  assert.match(exportDialog, /state: "open" \| "closed"/);
  assert.match(exportDialog, /const open = state === "open"/);
  assert.match(exportDialog, /data-state=\{state\}/);
  assert.match(exportDialog, /tabIndex=\{-1\}/);
  assert.match(exportDialog, /trapDialogFocus\(event, dialogRef\.current\)/);
  assert.match(exportDialog, /window\.addEventListener\("keydown", handleKeyDown\)/);
  assert.match(exportDialog, /document\.body\.style\.overflow = "hidden"/);
  assert.match(translationHook, /English[\s\S]*繁體中文[\s\S]*日本語[\s\S]*한국어/s);
  assert.match(translateDialog, /available\.map/);
  assert.match(translateDialog, /status === "SUCCEEDED" && run\.output && !run\.needs_retry/);
  assert.match(translateDialog, /disabled=\{!selected \|\| running\}/);
  assert.match(translateDialog, /onClick=\{onToggleHidden\}/);
  assert.match(translateDialog, /episode-translate-only[\s\S]*disabled=\{original\}/s);
  assert.match(translateDialog, /if \(onRequestSignIn\) onRequestSignIn\(\); else onTranslate/);
  assert.match(translateDialog, /episode-translate-close/);
  assert.match(translateDialog, /state: "open" \| "closed"/);
  assert.match(translateDialog, /event\.key === "Escape"/);
  assert.match(translateDialog, /tabIndex=\{-1\}/);
  assert.match(translateDialog, /event\.key !== "Tab"/);
  assert.match(translateDialog, /document\.activeElement === first[\s\S]*last\?\.focus\(\)/);
  assert.match(translateDialog, /window\.addEventListener\("keydown", keydown\)/);

  assert.match(alignmentCss, /\.episode-actions button,[\s\S]*background:\s*color-mix\(in srgb, var\(--surface-paper\) 55%, transparent\)[\s\S]*transition-duration:\s*150ms/s);
  assert.match(alignmentCss, /@media \(hover:\s*hover\) and \(pointer:\s*fine\)[\s\S]*\.episode-actions button:hover,[\s\S]*background:\s*var\(--surface-paper\)/s);
  assert.match(alignmentCss, /\.episode-actions button:active,[\s\S]*box-shadow:\s*none;[\s\S]*transform:\s*none/s);
  assert.match(alignmentCss, /\.episode-actions \.active\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--surface-paper\) 55%, transparent\)[^}]*color:\s*var\(--text-primary\)/s);
  assert.match(alignmentCss, /\.episode-queue-actions > button:first-child\s*\{[^}]*border-radius:\s*var\(--radius-control\) 0 0 var\(--radius-control\)/s);
  assert.match(alignmentCss, /\.episode-queue-actions > button:last-child\s*\{[^}]*border-radius:\s*0 var\(--radius-control\) var\(--radius-control\) 0/s);
  assert.match(alignmentCss, /\.action-menu\[data-state="open"\][^}]*150ms cubic-bezier\(\.4, 0, \.2, 1\)/s);
  assert.match(alignmentCss, /\.action-menu\[data-state="closed"\][^}]*pointer-events:\s*none;[^}]*episode-action-menu-out 150ms/s);
  assert.match(frameworkCss, /\.episode-actions button:active:not\(:disabled\),[\s\S]*\.episode-actions a:active\s*\{[^}]*opacity:\s*1/s);

  assert.match(dialogCss, /background:\s*color-mix\(in srgb, var\(--surface-canvas\) 80%, transparent\)/);
  assert.match(dialogCss, /backdrop-filter:\s*blur\(4px\)/);
  assert.match(dialogCss, /episode-dialog-overlay-in 200ms/);
  assert.match(dialogCss, /episode-dialog-panel-out 200ms/);
  assert.match(dialogCss, /\.episode-translate-dialog\s*\{[^}]*width:\s*min\(512px, 100%\)/s);
  const translationOptionsCss = await readFile(new URL("../../app/dashboard/episodes/[id]/episode-translation-options.module.css", import.meta.url), "utf8");
  assert.match(translationOptionsCss, /\.translationFooter\s*\{[^}]*border-top:\s*1px solid var\(--line\)/s);
  assert.match(dialogCss, /\.episode-translate-only\s*\{[^}]*height:\s*36px/s);
  assert.doesNotMatch(translateDialog, /episode-translate-progress|episode-translate-spinner/);
  assert.match(dialogCss, /@media \(max-width:\s*600px\)[\s\S]*\.episode-translate-dialog\s*\{[^}]*width:\s*100vw[^}]*border-radius:\s*0/s);

  assert.match(labPackage, /"episode-action-interaction-matrix": "node scripts\/episode-action-interaction-matrix\.mjs"/);
  assert.match(labPackage, /"episode-hero-hover-matrix": "node scripts\/episode-hero-hover-matrix\.mjs"/);
  assert.match(matrix, /phone-320[\s\S]*phone-390[\s\S]*tablet-768[\s\S]*desktop-1024[\s\S]*desktop-pressure-1089[\s\S]*desktop-pressure-1090[\s\S]*desktop-1440/s);
  assert.match(matrix, /pointer-down changed opacity, geometry, transform, or shadow/);
  assert.match(matrix, /outside click did not restore focus to More/);
  assert.match(matrix, /Export Escape skipped the 200ms closing state/);
  assert.match(matrix, /Translate Hide\/Show\/Close vertical geometry drifted/);
  assert.match(matrix, /mouse interaction left a focus-visible state on More/);
  assert.match(hoverMatrix, /selected-paused/);
  assert.match(hoverMatrix, /selected-with-upcoming-queue/);
  assert.match(hoverMatrix, /selected-and-persisted-queued/);
  assert.match(hoverMatrix, /const locales = \["zh", "en"\]/);
  assert.match(hoverMatrix, /system-light/);
  assert.match(hoverMatrix, /system-dark/);
  assert.match(hoverMatrix, /assertPreferences/);
  assert.match(hoverMatrix, /long title fixture was not rendered/);
  assert.match(hoverMatrix, /byline escapes the identity column/);
  assert.match(hoverMatrix, /scrimComputedHeight/);
  assert.match(hoverMatrix, /expanded hero retained a visible Scroll Chrome scrim/);
  assert.match(hoverMatrix, /contextOpacity <= 0\.01/);
  assert.match(hoverMatrix, /playback progress did not follow currentTime/);
  assert.match(hoverMatrix, /Podcast byline chevron did not move on hover/);
  assert.match(hoverMatrix, /Inactive knowledge tab text did not darken on hover/);
  assert.match(hoverMatrix, /hasTouch: true/);
  assert.match(alignmentCss, /\.podcast-byline\s*\{[^}]*max-width:\s*100%;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden/s);
  assert.match(alignmentCss, /\.podcast-byline > span:last-of-type\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*white-space:\s*nowrap;[^}]*text-overflow:\s*ellipsis/s);
  assert.match(alignmentCss, /\.podcast-byline svg\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;[^}]*flex:\s*0 0 16px/s);
});

test("ships the Podwise-aligned episode Clips states and real actions", async () => {
  const [workspaceSource, workspaceContent, navigation, episodeClips, clipActions, clipsPage, player, clipReview, layout, css, apiSource, migration, clipMatrix, clipLabPackage, transcriptSelection, localAudioAdapter, playerHotkeys, clipReviewHook] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    Promise.all(["use-workspace-navigation.ts", "use-workspace-navigation-state.ts"].map(name => readFile(new URL(`../../app/dashboard/episodes/[id]/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-clips.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-clip-actions-dialog.tsx", import.meta.url), "utf8"),
    // Web page + shared surface; iOS renders the same surface with native data and review.
    Promise.all(["page.tsx", "clips-library-surface.tsx"].map(name => readFile(new URL("../../app/dashboard/clips/" + name, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/ClipReviewPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    Promise.all([readFile(new URL("../../app/clip-workflow.css", import.meta.url), "utf8"), readFile(new URL("../../components/clip-review-player.css", import.meta.url), "utf8")]).then(parts => parts.join("\n")),
    readPythonSources("library/clip_api.py", "library/clip_service.py"),
    readFile(new URL("../../../migrations/008_clip_lists.sql", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/clip-create-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-selection.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/local-audio-adapter.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-hotkeys.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-clip-review.ts", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${workspaceContent}`;

  assert.match(playerHotkeys, /router\.push\("\/dashboard\/episodes\/" \+ current\.id \+ "\?tab=clips&t=" \+ Math\.floor\(currentTime\), \{ scroll: false \}\)/);
  assert.match(workspace, /<EpisodeClips/);
  assert.match(navigation, /router\.replace\(`/);
  assert.match(navigation, /url\.searchParams\.set\("t", String\(Math\.floor\(activeTime\)\)\)/);
  assert.match(navigation, /url\.searchParams\.delete\("from"\)/);
  assert.match(workspace, /onPlay=\{\(\) => player\.playEpisode\(asPlayerEpisode\(detail\)\)\}/);
  assert.match(episodeClips, /No clips yet\. Create one from the player or transcript\./);
  assert.match(episodeClips, /episode-clips-toolbar/);
  assert.match(episodeClips, /Review All/);
  assert.match(episodeClips, /Export All/);
  assert.match(episodeClips, /<ClipCard/);
  assert.match(episodeClips, /excerpt=\{excerptFor\(clip\)\}/);
  assert.doesNotMatch(episodeClips, /clip-composer|Clip a moment from the episode|Fine-tune the range/);
  assert.match(clipActions, /LibraryControlSurface/);
  const controlSurface = await readFile(new URL("../../components/LibraryControlSurface.tsx", import.meta.url), "utf8");
  assert.match(controlSurface, /<dialog/);
  assert.match(controlSurface, /<Drawer.Content/);
  assert.match(clipActions, /Clip actions/);
  assert.match(clipActions, /Go to Episode/);
  assert.match(clipActions, /Add to List/);
  assert.match(clipActions, /Delete Clip/);
  assert.match(player, /startClipReview/);
  assert.match(player, /toggleClipReviewAutoplay/);
  assert.match(player, /useClipReview\(\{/);
  assert.match(localAudioAdapter, /if \(!sameSource\) \{[\s\S]*audio\.src = url;[\s\S]*audio\.load\(\);/);
  assert.match(localAudioAdapter, /pendingSeek: Math\.max\(0, startSeconds\)/);
  assert.match(clipReviewHook, /const clipAudioRef = useRef<HTMLAudioElement>/);
  assert.match(clipReviewHook, /audio\.src = clipUrl\(clip\.id\)/);
  assert.match(player, /Clip Review is intentionally independent from the user's global episode playback/);
  assert.match(clipReviewHook, /clipAudioRef\.current\?\.pause\(\)/);
  assert.match(player, /audioRef\.current\?\.pause\(\)/);
  assert.doesNotMatch(player, /setCurrent\(null\)[\s\S]{0,180}setClipReview\(null\)/);
  assert.match(clipReview, /role="switch"/);
  assert.match(clipReview, /aria-checked=\{review\.autoplayNext\}/);
  assert.match(clipReview, /Previous Clip/);
  assert.match(clipReview, /Next Clip/);
  assert.match(clipReview, /Clip Playback Context/);
  assert.match(clipReview, /Expand Clip player/);
  assert.match(clipReview, /End Clip Review/);
  assert.match(clipsPage, /startClipReview/);
  assert.match(clipsPage, /<ClipCard/);
  assert.match(clipsPage, /role="status"/);
  assert.doesNotMatch(clipsPage, /Source context/);
  assert.match(layout, /import "\.\/clip-workflow\.css"/);
  assert.match(css, /\.workspace-content-clips\s*\{[^}]*width:\s*min\(672px, calc\(100% - 48px\)\)/s);
  assert.match(css, /\.episode-clips-empty\s*\{[^}]*margin:\s*80px 0 40px/s);
  const controlCss = await readFile(new URL("../../app/dashboard/episodes/[id]/episode-clip-control.module.css", import.meta.url), "utf8");
  assert.match(controlCss, /\.surface\s*\{[^}]*width:\s*448px;[^}]*min-height:\s*367px/s);
  assert.match(controlCss, /\.sheet\s*\{[^}]*inset:\s*auto 0 0;[^}]*width:\s*min\(576px, calc\(100% - 48px\)\)/s);
  assert.match(controlCss, /@media\(max-width:639px\)[\s\S]*\.sheet\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.clip-review-player\s*\{[^}]*bottom:\s*185px;[^}]*left:\s*12px;[^}]*width:\s*352px;[^}]*height:\s*488px/s);
  assert.match(css, /@media \(max-width:\s*1023px\)[\s\S]*\.clip-review-player\s*\{[^}]*bottom:\s*calc\(var\(--mobile-nav-height\) \+ var\(--compact-player-height\) \+ 4px\);[^}]*left:\s*0;[^}]*width:\s*352px/s);
  assert.match(css, /@media \(max-width:\s*639px\)[\s\S]*\.clip-review-player\s*\{[^}]*width:\s*calc\(100vw - 8px\)/s);
  assert.match(apiSource, /@router\.delete\("\/api\/clips\/\{clip_id\}"\)/);
  assert.match(apiSource, /@router\.put\("\/api\/lists\/\{list_id\}\/clips\/\{clip_id\}"\)/);
  assert.match(apiSource, /source_probe = self\.probe_audio\(audio_path\)/);
  assert.match(apiSource, /os\.getenv\("PNLAB_FFMPEG_BINARY"\)/);
  assert.match(apiSource, /shutil\.which\("ffmpeg"\)/);
  assert.match(apiSource, /"\+faststart"/);
  assert.match(apiSource, /output\.unlink\(missing_ok=True\)/);
  assert.match(apiSource, /self\.probe_audio\(output\)[\s\S]*?INSERT INTO clips/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS clip_list_memberships/);
  assert.match(clipLabPackage, /"clip-create-matrix": "node scripts\/clip-create-matrix\.mjs"/);
  assert.match(clipMatrix, /Input\.dispatchTouchEvent/);
  assert.match(clipMatrix, /page\.touchscreen\.tap/);
  assert.match(clipMatrix, /page\.mouse\.down/);
  assert.match(clipMatrix, /POST" && new URL\(response\.url\(\)\)\.pathname === "\/api\/clips"/);
  assert.match(clipMatrix, /readyState >= 1/);
  assert.match(clipMatrix, /paused === paused/);
  assert.match(clipMatrix, /episode-clip-card-link\[href=/);
  assert.match(clipMatrix, /getByRole\("alertdialog", \{ name: "删除片段", exact: true \}\)/);
  assert.match(clipMatrix, /audioStatus !== 404/);
  assert.match(transcriptSelection, /window\.visualViewport/);
  assert.match(transcriptSelection, /visualViewport\?\.width/);
  assert.match(transcriptSelection, /TRANSCRIPT_ACTIONS_VIEWPORT_GUTTER/);
  assert.match(css, /@media \(max-width: 640px\)/);
});
