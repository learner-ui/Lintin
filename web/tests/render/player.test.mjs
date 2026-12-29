import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readGlobalStyles } from "../support/source-contract.mjs";

test("ships the player, mobile nav, and dialog coexistence matrix", async () => {
  const [matrix, labPackage, frameworkCss, responsiveCss, transcriptSplitMatrix, historyFollowMatrix, progressPreviewMatrix] = await Promise.all([
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-overlay-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-transcript-split-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-player-history-follow-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-progress-preview-matrix.mjs", import.meta.url), "utf8"),
  ]);

  assert.match(matrix, /resolveEpisode/);
  assert.match(matrix, /\.library-row-more/);
  for (const viewport of ["phone-320", "phone-390", "tablet-768", "desktop-1024", "desktop-1440"]) {
    assert.match(matrix, new RegExp(`name: "${viewport}"`));
  }
  assert.match(matrix, /hasTouch: true, isMobile: true/);
  assert.match(matrix, /visualViewport/);
  assert.match(matrix, /phases\.compactEnd = await readSurfaces/);
  assert.match(matrix, /phases\.expandedTop = await readSurfaces/);
  assert.match(matrix, /phases\.expandedEnd = await readSurfaces/);
  assert.match(matrix, /phases\.settingsOpen = await readSurfaces/);
  assert.match(matrix, /phases\.queueOpen = await readSurfaces/);
  assert.match(matrix, /phases\.queueReorder = \{ before:/);
  assert.match(matrix, /phases\.queueEscapeClosed = await readSurfaces/);
  assert.match(matrix, /phases\.queueOutsideClosed = await readSurfaces/);
  assert.match(matrix, /phases\.dialogWithPlayer = await readSurfaces/);
  assert.match(matrix, /phases\.episodeEntry = \{/);
  assert.match(matrix, /entering detail did not replace expanded player with compact player/);
  assert.match(matrix, /SPA navigation replaced the persistent media owner or source/);
  assert.match(matrix, /playback clock did not continue across navigation/);
  assert.match(matrix, /Browser Back replayed the old expanded surface/);
  assert.match(matrix, /lastContent\.bottom > overlay\.rect\.y - 8/);
  assert.match(matrix, /compact progress click sought/);
  assert.match(matrix, /compact-preview-hover: compact progress mounted a time preview/);
  assert.match(matrix, /expanded-preview-hover: progress preview did not become visible/);
  assert.match(matrix, /expanded-preview-leave: preview jumped/);
  assert.match(matrix, /jump icon .* seconds are not optically below/);
  assert.match(matrix, /back 15 landed/);
  assert.match(matrix, /settings backdrop blur is missing/);
  assert.match(matrix, /Shift\+Tab escaped the modal/);
  assert.match(matrix, /persisted order does not match visual order/);
  assert.match(matrix, /await restoreQueue\(queueIdsBefore\)/);
  assert.match(matrix, /expandedTop\.maxScrollTop/);
  assert.match(labPackage, /"overlay-matrix": "node scripts\/player-overlay-matrix\.mjs"/);
  assert.match(labPackage, /"player-progress-preview-matrix": "node scripts\/player-progress-preview-matrix\.mjs"/);
  assert.match(labPackage, /"player-transcript-split-matrix": "node scripts\/player-transcript-split-matrix\.mjs"/);
  assert.match(labPackage, /"episode-player-history-follow-matrix": "node scripts\/episode-player-history-follow-matrix\.mjs"/);
  assert.match(historyFollowMatrix, /state=history&sort=newest&limit=1/);
  assert.match(historyFollowMatrix, /restoreMutations/);
  assert.match(historyFollowMatrix, /page\.on\("request"/);
  assert.match(historyFollowMatrix, /playingUserScroll/);
  assert.match(historyFollowMatrix, /pausedSynced/);
  assert.match(historyFollowMatrix, /resumedFollowing/);
  assert.match(historyFollowMatrix, /pageUnfollowedAfterReturn/);
  assert.match(historyFollowMatrix, /pageSyncedAfterReturn/);
  assert.match(historyFollowMatrix, /pagePlayingAfterReturn/);
  assert.match(historyFollowMatrix, /splitSyncedAfterShownotes/);
  assert.match(historyFollowMatrix, /splitSyncedAfterKeywords/);
  assert.match(historyFollowMatrix, /locatedCount/);
  assert.match(historyFollowMatrix, /visualViewport/);
  assert.match(historyFollowMatrix, /compact episode Ask button overlaps the player/);
  assert.match(historyFollowMatrix, /episode Ask button is hidden or outside the visual viewport/);
  assert.match(progressPreviewMatrix, /compact progress mounted a preview/);
  assert.match(progressPreviewMatrix, /expanded progress did not show a formatted preview/);
  assert.match(progressPreviewMatrix, /preview check issued mutation requests/);
  assert.match(transcriptSplitMatrix, /searchParams\.get\("layout"\)/);
  assert.match(transcriptSplitMatrix, /viewport\.width < 1024/);
  assert.match(transcriptSplitMatrix, /Episode Chat trigger intercepts the expanded player/);
  assert.match(transcriptSplitMatrix, /compact Transcript incorrectly mounted a side pane/);
  assert.match(transcriptSplitMatrix, /pageLocatedCount/);
  assert.match(transcriptSplitMatrix, /sideLocatedCount/);
  assert.match(transcriptSplitMatrix, /drawerCount/);
  assert.match(transcriptSplitMatrix, /global transcript drawer mounted/);
  assert.match(transcriptSplitMatrix, /closedState = await readState/);
  assert.match(transcriptSplitMatrix, /closing Transcript retained layout/);
  assert.match(transcriptSplitMatrix, /closing Transcript retained split layout/);
  assert.match(frameworkCss, /--ui-expanded-player-scroll-reserve:\s*244px/);
  assert.doesNotMatch(responsiveCss, /@media \(min-width: 1024px\) and \(max-width: 1180px\)/);
  assert.match(frameworkCss, /body:has\(\.expanded-player\) \.page-frame:not\(:has\(\.ask-workbench\)\)/);
});

test("persists the user's YouTube video visibility choice", async () => {
  const [youtube, media, matrix, packageJson] = await Promise.all([
    readFile(new URL("../../features/player/use-youtube-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/youtube-visibility-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);
  assert.match(youtube, /YOUTUBE_VIDEO_VISIBILITY_KEY = "shengzhi-youtube-video-visible"/);
  assert.match(youtube, /localStorage\.getItem\(YOUTUBE_VIDEO_VISIBILITY_KEY\) !== "false"/);
  assert.match(youtube, /localStorage\.setItem\(YOUTUBE_VIDEO_VISIBILITY_KEY, String\(videoVisible\)\)/);
  assert.doesNotMatch(media, /episode\.media\?\.kind === "youtube"\) \{\s*showVideo\(\)/s);
  assert.match(matrix, /refresh reopened the wrong video state/);
  assert.match(matrix, /second close did not survive refresh/);
  assert.match(packageJson, /"youtube-visibility-matrix": "node scripts\/youtube-visibility-matrix\.mjs"/);
});

test("ships measured queue-addition feedback from successful episode actions", async () => {
  const [provider, globalPlayer, feedbackView, feedbackHook, workspaceActions, playerCss, matrix, labPackage] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/GlobalPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerQueueAdditionFeedback.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-queue-feedback.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-actions.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-queue-feedback-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /const \{ feedback: queueFeedback, showQueueAddition \} = usePlayerQueueFeedback\(\)/);
  assert.match(provider, /showQueueAddition,[\s\S]*?queueFeedback=\{queueFeedback\}/s);
  assert.match(workspaceActions, /await player\.addToQueue\(episodeId, position\)[\s\S]*?catch \(error\)[\s\S]*?return;[\s\S]*?player\.showQueueAddition/s);
  assert.match(globalPlayer, /QueueAdditionFeedback feedback=\{queueFeedback\}/);
  assert.match(feedbackView, /data-player-queue-feedback/);
  assert.match(feedbackView, /data-player-queue-feedback-anchor/);
  assert.match(feedbackView, /aria-hidden="true"/);
  assert.match(feedbackView, /createPortal\(/);
  assert.match(feedbackHook, /PLAYER_QUEUE_FEEDBACK_HOLD_MS = 200/);
  assert.match(feedbackHook, /PLAYER_QUEUE_FEEDBACK_EXIT_MS = 700/);
  assert.match(feedbackHook, /PLAYER_QUEUE_FEEDBACK_REMOVE_MS =[\s\S]*?\+ 50/s);
  assert.match(playerCss, /\.player-queue-addition-feedback-anchor\s*\{[^}]*top:\s*-40px;[^}]*right:\s*8px;[^}]*width:\s*32px;[^}]*height:\s*32px/s);
  assert.match(playerCss, /\.player-queue-addition-feedback\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*calc\(var\(--z-player\) \+ 2\);[^}]*width:\s*32px;[^}]*height:\s*32px/s);
  assert.match(playerCss, /\.player-queue-addition-feedback\[data-state="leaving"\]\s*\{[^}]*opacity:\s*0;[^}]*translate:\s*0 32px/s);
  assert.match(matrix, /phone-320/);
  assert.match(matrix, /desktop-1440/);
  assert.match(matrix, /compact.*接着播放/s);
  assert.match(matrix, /expanded.*加入队尾/s);
  assert.match(matrix, /failed queue request displayed success feedback/);
  assert.match(matrix, /rapid queue actions did not replace and restart the feedback/);
  assert.match(matrix, /missing cover did not use the player fallback/);
  assert.match(matrix, /feedback border color drifted/);
  assert.match(matrix, /feedback easing drifted/);
  assert.match(matrix, /feedbackPaintsAboveAsk/);
  assert.match(matrix, /askReceivesPointer/);
  assert.match(labPackage, /"player-queue-feedback-matrix": "node scripts\/player-queue-feedback-matrix\.mjs"/);
});

test("ships Clip Review and global player coexistence contracts", async () => {
  const [labPackage, fixtureScript, provider, mediaHook, clipReviewHook, clipPlayer, rootLayout, clipCss, responsiveCss] = await Promise.all([
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../scripts/ensure_clip_fixture.py", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-clip-review.ts", import.meta.url), "utf8"),
    readFile(new URL("../../components/ClipReviewPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/clip-review-player.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
  ]);

  assert.match(labPackage, /"ensure-clip-fixture": "python3 \.\.\/\.\.\/scripts\/ensure_clip_fixture\.py --episode-id 123"/);
  assert.match(fixtureScript, /never falls\s+back to a generated tone/);
  assert.match(fixtureScript, /download_source\(enclosure_url, source\)/);
  assert.match(fixtureScript, /trim_clip\(source, clip_path, clip_seconds\)/);

  assert.match(provider, /useClipReview\(\{/);
  assert.match(provider, /usePlayerMedia\(\{/);
  assert.match(provider, /const pauseGlobalMedia = useCallback\(\(\) => audioRef\.current\?\.pause\(\), \[\]\)/);
  assert.match(provider, /useClipReview\(\{[^}]*\bpauseGlobalMedia,/);
  assert.match(mediaHook, /const startEpisode[\s\S]*pauseClipReview\(\)/);
  assert.match(mediaHook, /await sync\.start\(episode\.id, startSeconds\)/);
  assert.match(clipReviewHook, /const startClipReview[\s\S]*pauseGlobalMedia\(\)/);
  assert.match(clipReviewHook, /const endClipReview[\s\S]*setClipReview\(null\)/);
  assert.match(clipReviewHook, /clipAudioRef\.current\?\.pause\(\)/);
  assert.doesNotMatch(clipReviewHook.match(/const endClipReview[\s\S]*?\}, \[\]\);/)?.[0] ?? "", /setCurrent\(null\)/);
  assert.match(clipPlayer, /aria-haspopup="dialog"/);
  assert.match(clipPlayer, /<PlayerSettingsDialog variant="clip" presence=\{settings.state\}/);
  assert.match(clipPlayer, /settingsTriggerRef\.current\?\.focus\(\)/);
  assert.match(clipPlayer, /useTimedPresence\(200\)/);
  assert.match(rootLayout, /import "\.\/clip-workflow\.css"/);
  assert.match(clipCss, /\.clip-review-player\s*\{[^}]*bottom:\s*185px;[^}]*left:\s*12px/s);
  assert.match(clipCss, /body:has\(\.expanded-player\) \.clip-review-player\s*\{[^}]*bottom:\s*314px;[^}]*100dvh - 326px/s);
  assert.doesNotMatch(clipCss, /\.clip-review-settings-backdrop/);
  assert.match(responsiveCss, /@media \(max-width:\s*600px\)[\s\S]*\.player-drawer,[\s\S]*padding-right:\s*0;[\s\S]*padding-left:\s*0/s);
});

test("keeps shared player domain types with feature compatibility exports", async () => {
  const [provider, types, domain] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/player-types.ts", import.meta.url), "utf8"),
    readFile(new URL("../../../packages/podcast-domain/src/player.ts", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /import type \{[\s\S]*?ClipReviewItem,[\s\S]*?ClipReviewState,[\s\S]*?PlayerEpisode,[\s\S]*?PlayerMediaCommand,[\s\S]*?PlayerQueueAddition,[\s\S]*?\} from "\.\.\/features\/player\/player-types"/s);
  assert.match(provider, /export type \{ ClipReviewItem, PlayerEpisode, TranscriptSegment \} from "\.\.\/features\/player\/player-types"/);
  assert.doesNotMatch(provider, /export type PlayerEpisode\s*=|export type ClipReviewItem\s*=|export type TranscriptSegment\s*=/);
  assert.match(types, /export type \{ PlayerMedia, PlayerMediaCommand, PlayerEpisode \} from "\.\.\/\.\.\/\.\.\/packages\/podcast-domain\/src\/player"/);
  assert.match(domain, /export type PlayerMedia\s*=/);
  assert.match(domain, /export type PlayerMediaCommand\s*=\s*\{/);
  assert.match(domain, /export type PlayerEpisode\s*=\s*\{/);
  assert.doesNotMatch(domain, /RequestInit|from ["'](?:next|react)/);
  assert.match(types, /export type PlayerQueueAddition\s*=\s*\{/);
  assert.match(types, /export type PlayerQueueFeedback\s*=\s*PlayerQueueAddition/);
  assert.match(types, /export type TranscriptSegment\s*=\s*\{/);
  assert.match(types, /export type ClipReviewItem\s*=\s*\{/);
  assert.match(types, /export type ClipReviewState\s*=\s*\{/);
});

test("keeps player keyboard lifecycle in its feature hook", async () => {
  const [provider, hotkeys] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-hotkeys.ts", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /usePlayerHotkeys\(\{/);
  assert.doesNotMatch(provider, /window\.addEventListener\("keydown"/);
  assert.match(hotkeys, /window\.addEventListener\("keydown"/);
  assert.match(hotkeys, /matchPlayerHotkey\(event\)/);
  assert.match(hotkeys, /action === "play"\) togglePlay\(\)/);
  assert.match(hotkeys, /action === "back"\) seek\(currentTime - 10\)/);
  assert.match(hotkeys, /action === "forward"\) seek\(currentTime \+ 10\)/);
  assert.match(hotkeys, /action === "help"\) openHotkeys\(\)/);
  assert.match(hotkeys, /action === "clip" && current\) router\.push/);
  assert.doesNotMatch(hotkeys, /window\.location\.assign/);
  assert.match(hotkeys, /Math\.max\(\.5, value - \.25\)/);
  assert.match(hotkeys, /Math\.min\(3\.5, value \+ \.25\)/);
});

test("keeps YouTube command payload generation in the player feature", async () => {
  const [provider, youtube, dispatch] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-youtube-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/youtube-command-dispatch.ts", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /useYouTubeMedia\(\)/);
  assert.doesNotMatch(provider, /setMediaCommand\(\{ id: mediaCommandIdRef\.current/);
  assert.match(youtube, /createNextYouTubeCommand/);
  assert.match(dispatch, /export function createNextYouTubeCommand/);
  assert.match(dispatch, /return \{ id: previousId \+ 1, action, seconds \}/);
});

test("keeps queue loading and mutations in the player queue hook", async () => {
  const [provider, queueHook, queueApi] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-queue.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/player-queue-api.ts", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /usePlayerQueue\(\{ current, request: api, text, readOnly: betaReadOnly \|\| guestPlayback, enabled: !guestPlayback, authorize: requireMember \}\)/);
  assert.match(provider, /guestPlayback \|\| betaReadOnly \? null : new PlaybackSync/);
  assert.match(provider, /usePlayerHistory\(\{ request: api, enabled: !guestPlayback \}\)/);
  assert.doesNotMatch(provider, /fetchPlayerQueue|persistQueueOrder|clearPlayerQueue|savePlayerQueueAsList/);
  assert.doesNotMatch(provider, /const \[queue, setQueue\] = useState/);
  assert.match(queueHook, /const \[queue, setQueue\] = useState<PlayerEpisode\[\]>\(\[\]\)/);
  assert.match(queueHook, /fetchPlayerQueue\(request\)/);
  assert.match(queueHook, /saveQueueAsList\(request, name\.trim\(\), items\)/);
  assert.match(queueHook, /persistQueueOrder\(request, items, current, queue\)/);
  assert.match(queueHook, /clearPlayerQueue\(request, queue\)/);
  assert.match(queueApi, /export type (?:PlayerApiRequest|\{ PlayerApiRequest \})/);
});

test("keeps playback position persistence in the player progress hook", async () => {
  const [provider, progress, types, queueApi] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-progress.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/player-types.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/player-queue-api.ts", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /usePlayerProgress\(\{[\s\S]*sync,[\s\S]*setCurrentTime,[\s\S]*setMediaDuration,[\s\S]*setPlaying,[\s\S]*\}\)/);
  assert.doesNotMatch(provider, /api\(`\/api\/episodes\/\$\{current\.id\}\/state`/);
  assert.match(provider, /onLoadedMetadata=\{handleAudioLoadedMetadata\}/);
  assert.match(provider, /onPlay=\{handleAudioPlay\}/);
  assert.match(provider, /onPause=\{handleAudioPause\}/);
  assert.match(provider, /onTimeUpdate=\{handleAudioTimeUpdate\}/);
  assert.match(progress, /sync\?\.checkpoint\(source\.id, source\.seconds\)/);
  assert.match(progress, /setInterval\(backgroundFlush, 5000\)/);
  assert.match(progress, /addEventListener\("pagehide", backgroundFlush\)/);
  assert.match(progress, /current\?\.media\?\.kind === "youtube"/);
  assert.match(types, /export type PlayerApiRequest/);
  assert.match(queueApi, /export type \{ PlayerApiRequest \} from "\.\/player-types"/);
});

test("restores the latest playback history without autoplay", async () => {
  const [provider, historyHook, historyApi, mediaHook, localAudio, packageSource] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-history.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/player-history-api.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/local-audio-adapter.ts", import.meta.url), "utf8"),
    readFile(new URL("../../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /const recentPlayback = usePlayerHistory\(\{ request: api, enabled: !guestPlayback \}\)/);
  assert.match(provider, /if \(historyRestoredRef\.current \|\| !recentPlayback\) return;[\s\S]*sync\.restore\(recentPlayback\.episode\.id\)/s);
  assert.match(provider, /state\.playback_finished \? 0 : state\.play_position_seconds, true/);
  assert.match(historyApi, /state=history&sort=newest&limit=1/);
  assert.match(historyApi, /request<PlayerHistoryEpisodeResponse\[]>\(PLAYER_HISTORY_PATH, \{ signal \}\)/);
  assert.match(historyHook, /new AbortController\(\)/);
  assert.match(historyHook, /requestVersionRef\.current !== requestVersion/);
  assert.match(historyHook, /controller\.abort\(\)/);
  assert.doesNotMatch(historyHook, /playEpisode|togglePlay|playLocalAudio/);
  assert.match(mediaHook, /pendingLoadIntent = useRef<"play" \| "restore">\("play"\)/);
  assert.match(mediaHook, /loadIntent === "restore"[\s\S]*prepareLocalEpisodeAudio/s);
  assert.match(mediaHook, /const restoreEpisode = useCallback\([\s\S]*setPlaying\(false\)[\s\S]*setCurrent\(episode\)/s);
  assert.match(localAudio, /export function prepareLocalEpisodeAudio/);
  assert.match(packageSource, /"test:player-history": "node --experimental-strip-types --test tests\/player-history\.test\.ts"/);
});

test("keeps cross-media playback coordination in explicit feature hooks", async () => {
  const [provider, media, youtube, localAudio, playbackStart, playbackCompatibility] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-youtube-media.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/local-audio-adapter.ts", import.meta.url), "utf8"),
    readFile(new URL("../../../packages/podcast-domain/src/playback-start.ts", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/player-playback-start.ts", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /useYouTubeMedia\(\)/);
  assert.match(provider, /usePlayerMedia\(\{/);
  assert.doesNotMatch(provider, /const pendingStart = useRef/);
  assert.doesNotMatch(provider, /const mediaCommandIdRef = useRef/);
  assert.doesNotMatch(provider, /loadLocalEpisodeAudio\(|releaseLocalAudioForVideo\(|seekLocalAudio\(|toggleLocalAudio\(/);
  assert.doesNotMatch(provider, /const playEpisode = useCallback|const seek = useCallback|const togglePlay = useCallback/);
  assert.match(media, /useEffect\(\(\) => \{[\s\S]*releaseLocalAudioForVideo\(audio\)[\s\S]*loadLocalEpisodeAudio/);
  assert.match(media, /const playEpisode = useCallback/);
  assert.match(media, /const seek = useCallback/);
  assert.match(media, /const togglePlay = useCallback/);
  assert.match(media, /const reportMediaEnded = useCallback/);
  assert.match(media, /state\?\.play_position_seconds \?\? startSeconds/);
  assert.match(media, /playEpisode\(current, start\); return;/);
  assert.match(media, /await sync\.advance\(current\.id/);
  assert.match(youtube, /const mediaCommandIdRef = useRef\(0\)/);
  assert.match(youtube, /createNextYouTubeCommand/);
  assert.match(youtube, /const toggleVideo = useCallback/);
  assert.match(youtube, /YOUTUBE_VIDEO_VISIBILITY_KEY = "shengzhi-youtube-video-visible"/);
  assert.match(youtube, /localStorage\.getItem\(YOUTUBE_VIDEO_VISIBILITY_KEY\) !== "false"/);
  assert.match(youtube, /localStorage\.setItem\(YOUTUBE_VIDEO_VISIBILITY_KEY, String\(videoVisible\)\)/);
  assert.doesNotMatch(media, /episode\.media\?\.kind === "youtube"\) \{\s*showVideo\(\)/s);
  assert.match(localAudio, /export function loadLocalEpisodeAudio/);
  assert.match(playbackStart, /requested >= knownDuration \? 0 : requested/);
  assert.match(playbackCompatibility, /export \{ resolveEpisodePlaybackStart \} from "\.\.\/\.\.\/\.\.\/packages\/podcast-domain\/src\/playback-start\.ts"/);
});

test("keeps compact player markup in a shared presentational surface", async () => {
  const [globalPlayer, compactPlayer, cover] = await Promise.all([
    readFile(new URL("../../components/GlobalPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/CompactPlayerSurface.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerCover.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(globalPlayer, /import \{ CompactPlayerSurface \} from "\.\/CompactPlayerSurface"/);
  assert.match(globalPlayer, /<CompactPlayerSurface[\s\S]*onTogglePlay=\{onTogglePlay\}/);
  assert.doesNotMatch(globalPlayer, /<div className="compact-player-controls">/);
  assert.match(compactPlayer, /export function CompactPlayerSurface/);
  assert.match(compactPlayer, /className="compact-player-controls"/);
  assert.match(compactPlayer, /onToggleVideo\?/);
  assert.match(compactPlayer, /compact-player-video-toggle/);
  assert.match(cover, /current\.imageUrl/);
  assert.match(cover, /className=\{className\}/);
});

test("ships expanded playback and audited OpenAI-compatible workflows", async () => {
  const [playerSource, playerOverlays, globalPlayer, playerSettings, queueDrawer, hotkeysDialog, settingsPage, llmSettings, askPage, askConversation, askComposer, askSourceDialog, workspaceSource, playerHandoff, workspaceProjection, relatedSection, workspaceActions, workspaceSidePanels, workspaceTools, navigation, scrollHandoff, translationHook, transcriptReader, transcriptFollow, transcriptSearch, transcriptSelection, transcriptDom, transcriptLocator, transcriptTools, transcriptHighlightDialog, episodeTypes, episodeSummary] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-overlays.ts", import.meta.url), "utf8"),
    readFile(new URL("../../components/GlobalPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerSettingsDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerQueueDrawer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../components/PlayerHotkeysDialog.tsx", import.meta.url), "utf8"),
    Promise.all(["page.tsx", "settings-page-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    Promise.all(["llm-provider-settings.tsx", "llm-provider-settings-surface.tsx"].map(name => readFile(new URL(`../../app/dashboard/settings/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/ask/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-conversation.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-composer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/ask/ask-source-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-player-handoff.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-related-section.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-actions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-side-panels.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-tools-dialog.tsx", import.meta.url), "utf8"),
    Promise.all(["use-workspace-navigation.ts", "use-workspace-navigation-state.ts"].map(name => readFile(new URL(`../../app/dashboard/episodes/[id]/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-workspace-scroll-handoff.ts", import.meta.url), "utf8"),
    Promise.all(["use-episode-translation-state.ts", "use-episode-translations.ts"].map(name => readFile(new URL(`../../app/dashboard/episodes/[id]/${name}`, import.meta.url), "utf8"))).then(parts => parts.join("\n")),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript-reader.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-follow.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-search.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-selection.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/transcript-dom.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-locator.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript/use-transcript-tools.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/transcript-highlight-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-types.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-summary.tsx", import.meta.url), "utf8"),
  ]);
  const player = `${playerSource}\n${playerOverlays}\n${globalPlayer}\n${playerSettings}\n${queueDrawer}\n${hotkeysDialog}`;
  const settings = `${settingsPage}\n${llmSettings}`;
  const workspaceNavigation = `${workspaceSource}\n${playerHandoff}\n${workspaceProjection}\n${relatedSection}\n${workspaceActions}\n${workspaceSidePanels}\n${workspaceTools}\n${navigation}`;
  const workspace = `${workspaceNavigation}\n${scrollHandoff}\n${translationHook}\n${transcriptReader}\n${transcriptFollow}\n${transcriptSearch}\n${transcriptSelection}\n${transcriptDom}\n${transcriptLocator}\n${transcriptTools}\n${transcriptHighlightDialog}\n${episodeTypes}\n${episodeSummary}`;
  const ask = `${askPage}\n${askConversation}\n${askComposer}\n${askSourceDialog}`;

  assert.match(player, /Expanded player/);
  assert.match(player, /Playback settings/);
  assert.match(player, /collapseExpandedPlayer/);
  assert.match(playerSource, /usePathname\(\)/);
  assert.match(playerSource, /shouldCollapsePlayerOnEpisodeEntry\(previousPathname, pathname\)/);
  assert.match(playerSource, /closeSurfacesForNavigation\(\)/);
  assert.match(player, /name="chevron-down"/);
  assert.match(player, /name=\{direction === "back" \? "rotate-ccw" : "rotate-cw"\}/);
  assert.match(player, /expanded-player-title/);
  assert.match(globalPlayer, /seconds=\{15\}/);
  assert.match(globalPlayer, /seconds=\{30\}/);
  assert.match(globalPlayer, /name="door-open"/);
  assert.match(player, /aria-label=\{text\("播放速度", "Playback speed"\)\}/);
  assert.match(player, /aria-label=\{text\("音量", "Volume"\)\}/);
  assert.match(player, /Save as List/);
  assert.doesNotMatch(playerSource, /PlayerTranscriptDrawer/);
  assert.match(playerSource, /buildPlayerTranscriptDestination\(\{/);
  assert.match(playerSource, /window\.matchMedia\(PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY\)\.matches/);
  assert.match(navigation, /requestedLayout/);
  assert.match(navigation, /finiteNonNegative\(searchParams\.get\("t"\)\)/);
  assert.match(navigation, /finiteNonNegative\(searchParams\.get\("locate"\)\)/);
  assert.match(navigation, /const closeSplitWorkspace = useCallback\(\(\)[\s\S]*?router\.replace\(`/);
  assert.doesNotMatch(navigation, /function closeSplitWorkspace\(\)[\s\S]*?history\.replaceState/);
  assert.match(workspaceSource, /useWorkspaceScrollHandoff\(\{ activeWorkspaceMode, routeWorkspaceMode \}\)/);
  assert.doesNotMatch(workspaceSource, /workspaceScrollHandoffRef|workspaceReadingAnchorIdRef/);
  assert.match(scrollHandoff, /const workspaceScrollHandoffRef = useRef<WorkspaceScrollHandoff \| null>\(null\);/);
  assert.match(scrollHandoff, /const workspaceReadingAnchorIdRef = useRef<string \| null>\(null\);/);
  assert.match(scrollHandoff, /distanceFromEnd: Math\.max\(0, maxScrollTop -/);
  assert.match(scrollHandoff, /const queueScrollHandoff = useCallback\(\(mode: WorkspaceMode, explicitAnchor\?: HTMLElement \| null\)[\s\S]*?workspaceScrollHandoffRef\.current = \{[\s\S]*?anchorId: anchor\?\.id \|\| null,[\s\S]*?anchorTop: anchor\?\.top \?\? null/s);
  assert.match(navigation, /const selectWorkspaceMode = useCallback\(\(value: WorkspaceMode, explicitAnchor\?: HTMLElement \| null\)[\s\S]*?queueScrollHandoff\(value, explicitAnchor\)/s);
  assert.match(playerHandoff, /const seek = useCallback\([\s\S]*?Number\.isFinite\(seconds\) \|\|[\s\S]*?seconds < 0/s);
  assert.match(playerHandoff, /const safeSeconds =[\s\S]*?Number\.isFinite\(seconds\) && seconds >= 0 \? seconds : 0/);
  assert.match(navigation, /const closeSplitWorkspace = useCallback\(\(\)[\s\S]*?queueScrollHandoff\("content"\)/s);
  assert.match(scrollHandoff, /useLayoutEffect\(\(\) => \{[\s\S]*?anchoringTarget\.style\.overflowAnchor = "none";/s);
  assert.match(scrollHandoff, /const preservedTop = Math\.max\(0, targetMaxScrollTop - handoff\.distanceFromEnd\);/);
  assert.match(scrollHandoff, /if \(target instanceof Window\) \{\s*scrollWindowImmediately\(preservedTop\);\s*\} else \{/s);
  assert.match(scrollHandoff, /else \{\s*scrollWindowImmediately\(0\);\s*target\.scrollTop = preservedTop;/s);
  assert.match(scrollHandoff, /const routeSettled = handoff\.mode === "content"[\s\S]*?if \(routeSettled\) workspaceScrollHandoffRef\.current = null;/s);
  assert.match(navigation, /router\.replace\(`\$\{url\.pathname\}\$\{url\.search\}`, \{ scroll: false \}\)/);
  assert.match(episodeSummary, /data-workspace-scroll-anchor=\{`summary-outline-\$\{index\}`\}/);
  assert.match(episodeSummary, /event\.currentTarget\.closest<HTMLElement>\("\[data-workspace-scroll-anchor\]"\)/);
  assert.match(workspaceSidePanels, /WorkspaceTranscriptPanel/);
  assert.match(playerSource, /<PlayerHotkeysDialog/);
  assert.match(playerOverlays, /hotkeysTriggerRef/);
  assert.match(playerSource, /closeHotkeys/);
  assert.match(hotkeysDialog, /<dialog/);
  assert.match(hotkeysDialog, /showModal/);
  assert.match(hotkeysDialog, /addEventListener\("cancel"/);
  assert.match(hotkeysDialog, /keepFocusInside/);
  assert.match(hotkeysDialog, /useBackdropDismiss\(onClose\)/);
  assert.match(hotkeysDialog, /\{\.\.\.backdropDismiss\}/);
  assert.match(hotkeysDialog, /hotkey-groups/);
  assert.match(hotkeysDialog, /className="hotkey-keys"/);
  assert.match(hotkeysDialog, /className="hotkey-groups"/);
  assert.doesNotMatch(hotkeysDialog, /hotkeys-footer|className="hotkey-group"|className="hotkey-list"/);
  assert.match(settings, /OpenAI-compatible service/);
  assert.match(settings, /Responses API/);
  assert.match(settings, /Chat Completions/);
  assert.match(settings, /macOS 钥匙串/);
  assert.match(settings, /Model services/);
  assert.match(settings, /developer-service-picker/);
  assert.match(settings, /activateProvider/);
  assert.match(settings, /选择已读取的模型/);
  assert.match(settings, /手动输入其他模型/);
  assert.match(settings, /pnlab-ai-settings-revision/);
  assert.match(settings, /pnlab-ai-settings-updated/);
  assert.match(ask, /Lintin answer/);
  assert.match(askPage, /api<AIProvider\[]>\([\s\S]*validateAIProviderSettingsList/);
  const askSession = await readFile(new URL("../../app/dashboard/ask/ask-query-session.ts", import.meta.url), "utf8");
  assert.match(askPage, /startAskQuery\(clean, providerId\)/);
  assert.match(askSession, /provider_id: providerId/);
  assert.match(askSourceDialog, /<p>\{source\.text\}<\/p>/);
  assert.match(workspace, /Experimental snippet review/);
  assert.match(workspace, /Developer current/);
  assert.doesNotMatch(workspace, /Use for this task/);
  assert.doesNotMatch(workspace, /className="episode-ai-provider"><span>[^<]*<\/span><select/);
  assert.match(workspace, /never overwrites the faithful transcript/);
  assert.match(workspace, /Play next/);
  assert.match(workspace, /Add to end/);
  assert.match(workspace, /Related Episodes/);
  assert.match(workspace, /"内容提纲", "Outlines"/);
  assert.match(translationHook, /const translate = useCallback\(async \(languageCode: string\)/);
  assert.match(translationHook, /method:\s*"POST"/);
  assert.match(translationHook, /language_code:\s*languageCode, provider_id:\s*Number\(provider\)/);
  assert.match(translationHook, /authorize: \(\) => aiProviderId \? String\(aiProviderId\) : null/);
  assert.match(translationHook, /translation is ready\. Select Use to view it/);
  assert.doesNotMatch(workspaceSource, /summary-ai-provider|summary-ai-cta/);
  assert.doesNotMatch(episodeSummary, /摘要生成模型|Summary generation model|ai-regenerate-controls/);
  assert.match(workspace, /生成智能摘要/);
  assert.match(workspace, /智能摘要会发送本集完整忠实审校稿/);
  assert.match(workspace, /<TranscriptReader/);
  const projection = await readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8");
  assert.match(projection, /sentences: detail\.sentences/);
  assert.match(workspaceSource, /<WorkspaceTranscriptPanel\s+\{\.\.\.transcriptReaderProps\}/);
  assert.match(workspace, /与音频同步：开/);
  assert.match(workspace, /Sync with audio: ON/);
  assert.match(workspace, /shouldShowTranscriptFollowLocator\(Boolean\(activeSentence\), followPlayback\)/);
  assert.match(workspace, /showFollowLocator \? <button/);
  assert.doesNotMatch(workspace, /playing && activeSentence|lostPlaybackFocus/);
  assert.match(workspace, /restorePlaybackFocus/);
  assert.match(workspaceSource, /const \[transcriptFollowPlayback, setTranscriptFollowPlayback\] = useWorkspaceTranscriptSync\(\);/);
  assert.match(workspaceSource, /onTranscriptFollowPlaybackChange: setTranscriptFollowPlayback/);
  assert.match(projection, /followPlayback: transcriptFollowPlayback/);
  assert.match(transcriptFollow, /followPlayback: boolean;/);
  assert.match(transcriptFollow, /onFollowPlaybackChange: \(following: boolean\) => void;/);
  assert.match(transcriptFollow, /onFollowPlaybackChange\(false\)/);
  assert.match(transcriptFollow, /onFollowPlaybackChange\(true\)/);
  assert.doesNotMatch(transcriptFollow, /const \[followPlayback, setFollowPlayback\]/);
  assert.match(transcriptFollow, /setFollowNotice\(true\)/);
  assert.match(workspace, /transcriptScrollTarget\(rootRef\.current\)/);
  assert.match(transcriptFollow, /programmaticScrollRef\.current/);
  assert.match(transcriptFollow, /addEventListener\("scroll", stopFollowingFromScroll/);
  assert.match(transcriptFollow, /addEventListener\("wheel", stopFollowingFromDirectInput/);
  assert.match(transcriptFollow, /if \(pointerScrollbarDragRef\.current\) disableFollowing\(\);/);
  assert.match(transcriptFollow, /canScroll && event\.clientX >= scrollbarEdge - scrollbarWidth/);
  assert.doesNotMatch(transcriptFollow, /if \(programmaticScrollRef\.current\)[\s\S]{0,240}\}\s*disableFollowing\(\);/);
  assert.match(transcriptFollow, /scheduleProgrammaticScrollFinish\(TRANSCRIPT_PROGRAMMATIC_SCROLL_SETTLE_MS\)/);
  assert.match(transcriptFollow, /stopFollowingFromDirectInput = \(\) => \{[\s\S]*?finishProgrammaticScroll\(\);[\s\S]*?disableFollowing\(\);/s);
  assert.doesNotMatch(transcriptFollow, /activeSentenceNeedsLocator|lostPlaybackFocus/);
  assert.match(workspace, /document\.querySelector<HTMLElement>\("\.episode-sticky-nav"\)/);
  assert.match(workspace, /document\.querySelector<HTMLElement>\("\.global-player"\)/);
  assert.match(workspace, /player\.getBoundingClientRect\(\)\.top/);
  assert.match(workspace, /scrollTarget instanceof Window/);
  assert.match(workspace, /scrollTarget\.scrollTo\(\{ top: scrollTarget\.scrollTop \+ delta, behavior: motion \}\)/);
  assert.match(transcriptLocator, /handledExternalRequestRef\.current === locateTarget\.requestId/);
  assert.match(transcriptLocator, /const node = transcriptSentenceNode\(rootRef\.current, target\.id\);[\s\S]*?if \(!node\) return;[\s\S]*?handledExternalRequestRef\.current = locateTarget\.requestId;[\s\S]*?locateTranscriptSentence\(node, rootRef\.current\);[\s\S]*?onLocateConsumed\(locateTarget\.requestId\);/s);
  assert.match(transcriptFollow, /if \(!followPlayback \|\| !playing \|\| !activeSentence\) return;[\s\S]*?scrollTranscriptSentence\(node, rootRef\.current\);/s);
  assert.match(transcriptDom, /scrollViewportTop \+ scrollViewportHeight \/ 3/);
  assert.doesNotMatch(transcriptDom, /TRANSCRIPT_FOLLOW_TARGET_OFFSET/);
  assert.match(transcriptReader, /from "\.\/transcript\/transcript-dom"/);
  assert.doesNotMatch(transcriptReader, /function transcriptScrollTarget|function transcriptSentenceVisualBounds/);
  assert.match(transcriptDom, /export function findActiveTranscriptSentence/);
  assert.match(transcriptDom, /while \(low < high\)/);
  assert.doesNotMatch(workspace, /max-width: 900px/);
  assert.doesNotMatch(workspace, /TRANSCRIPT_PLAYER_CLEARANCE/);
  assert.match(transcriptFollow, /if \(!hasTranscriptTools \|\| !playing\) return;/);
  assert.match(transcriptFollow, /scrollTarget\.addEventListener\("wheel", stopFollowingFromDirectInput/);
  assert.match(transcriptFollow, /scrollTarget\.addEventListener\("touchmove", stopFollowingFromDirectInput/);
  assert.doesNotMatch(transcriptReader, /rootRef\.current\?\.contains\(target\)/);
  assert.doesNotMatch(transcriptFollow, /updatePlaybackFocus|resize.*PlaybackFocus/);
  assert.match(workspace, /搜索逐字稿/);
  assert.match(workspace, /复制完整逐字稿/);
  assert.match(workspace, /跳转到时间/);
  assert.match(workspace, /调整时间偏移/);
  assert.match(workspace, /分享高亮/);
  assert.match(workspace, /locateTranscriptSentence/);
  assert.match(workspace, /jumpToTranscriptTime/);
  assert.match(workspace, /这句话的操作/);
  assert.match(workspace, /selectTranscriptText/);
  assert.match(transcriptSelection, /window\.getSelection\(\)/);
  assert.match(transcriptSelection, /readingStageRef/);
  assert.match(transcriptSelection, /closest<HTMLElement>\("\[data-transcript-fragment\]"\)/);
  assert.match(transcriptSelection, /range\.selectNodeContents\(fragment && clickedSentence\.contains\(fragment\) \? fragment : clickedSentence\)/);
  assert.match(transcriptSelection, /nativeSelection\.addRange\(range\)/);
  assert.match(transcriptSelection, /positionTranscriptActions/);
  assert.match(transcriptSelection, /TRANSCRIPT_ACTIONS_GAP = 20/);
  assert.match(transcriptSelection, /TRANSCRIPT_ACTIONS_MAX_WIDTH = 344/);
  assert.match(transcriptSelection, /TRANSCRIPT_ACTIONS_VIEWPORT_GUTTER = 10/);
  assert.match(transcriptSelection, /TRANSCRIPT_ACTIONS_CONTENT_START_GUTTER = 10/);
  assert.match(transcriptSelection, /TRANSCRIPT_ACTIONS_CONTENT_END_GUTTER = 4/);
  assert.match(transcriptSelection, /bounds\.bottom - stageBounds\.top \+ TRANSCRIPT_ACTIONS_GAP/);
  assert.match(transcriptSelection, /const useContentBounds = contentMinimum <= contentMaximum/);
  assert.match(transcriptSelection, /toolbarViewportLeft \+ toolbarWidth \/ 2 - stageBounds\.left/);
  assert.match(workspace, /<section ref=\{rootRef\} onPointerDown=\{startTranscriptSelection\} onPointerUp=\{selectTranscriptText\}/);
  assert.match(workspace, /<div ref=\{readingStageRef\} className="transcript-reading-stage">[\s\S]*?className=\{`transcript-sentence-actions/);
  assert.match(workspace, /aria-modal="true"/);
  assert.match(workspace, /transcript-menu-separator/);
  assert.match(workspace, /navigateMoreMenu/);
  assert.match(workspace, /moreMenuRef\.current\?\.querySelector<HTMLButtonElement>/);
  assert.match(workspace, /window\.addEventListener\("pointerdown", closeOutside\)/);
  assert.match(transcriptReader, /useTranscriptTools\(\{/);
  assert.match(transcriptTools, /const jumpToTranscriptTime = useCallback/);
  assert.doesNotMatch(workspace, /showSentenceActions/);
  assert.match(workspace, /groupTranscriptTurns/);
  assert.match(workspace, /<AppIcon name="text-search"/);
  assert.match(workspace, /<AppIcon name="chevrons-left-right-ellipsis"/);
  assert.match(transcriptFollow, /const TRANSCRIPT_FOLLOW_NOTICE_MS = 4000;/);
  assert.match(transcriptFollow, /setTimeout\(\(\) => setFollowNotice\(false\), TRANSCRIPT_FOLLOW_NOTICE_MS\)/);
  assert.match(transcriptSearch, /setSubmittedSearch\(searchQuery\)/);
  assert.match(transcriptSearch, /setSearchOpen\(\(value\) => !value\)/);
  assert.match(workspace, /<AppIcon name="copy"/);
  assert.match(workspace, /<AppIcon name="share"/);
  assert.match(workspace, /text\("播放", "Play"\)/);
  assert.match(workspace, /text\("复制", "Copy"\)/);
  assert.match(workspace, /text\("片段", "Clip"\)/);
  assert.match(workspace, /text\("分享", "Share"\)/);
  assert.match(transcriptSelection, /const closeSentenceActions = useCallback/);
  assert.match(workspace, /const startSeconds = selection\.sentence\.start_seconds; closeSentenceActions\(\); seek\(Math\.max\(0, startSeconds \+ offset\)\)/);
  assert.match(transcriptSelection, /showActionNotice\(text\("已复制", "Copied"\)\)/);
  assert.match(transcriptSelection, /setTimeout\(\(\) => setActionNotice\(null\), 2000\)/);
  assert.match(transcriptSelection, /await createClip\(sentence, selection\?\.contextual === true\);[\s\S]*?finally \{[\s\S]*?setClipBusy\(false\);[\s\S]*?closeSentenceActions\(\)/);
  assert.match(workspace, /disabled=\{clipBusy\}[\s\S]*?text\("片段", "Clip"\)/);
  assert.doesNotMatch(workspace, /clipBusy \? text\("生成中", "Creating"\)/);
  assert.match(transcriptSelection, /setSharedSentence\(sentence\)/);
  assert.match(workspace, /<TranscriptHighlightDialog/);
  assert.match(workspace, /createPortal\(<dialog/);
  assert.match(workspace, /dialog\?\.showModal\(\)/);
  assert.match(workspace, /onCancel=.*preventDefault\(\); dismiss\(\)/);
  assert.match(workspace, /document\.body\.style\.overflow = overflow/);
  assert.match(workspace, /highlightUrl\(sentence\)/);
  assert.match(workspace, /navigator\.clipboard\.writeText\(highlightUrl\(sentence\)\)/);
  assert.match(workspace, /useClipShareImage\(cardRef/);
  assert.doesNotMatch(transcriptReader, /navigator\.share/);
  assert.doesNotMatch(workspace, /分段阅读/);
  assert.doesNotMatch(workspace, /章节阅读/);
  assert.doesNotMatch(workspace, /segmentMode/);
  assert.doesNotMatch(workspace, /groupTranscriptSegments/);
  assert.match(workspace, /qa-question-row/);
  assert.match(workspace, /qa-answer/);
});

test("reuses the complete current-player surface in the episode player split", async () => {
  const [provider, overlays, globalPlayer, workspaceSource, playerHandoff, workspaceProjection, workspaceSidePanels, episodeTypes, css, playerCss, frameworkCss, touchCss, labPackage, matrix, youtubeMatrix] = await Promise.all([
    readFile(new URL("../../components/PlayerProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../features/player/use-player-overlays.ts", import.meta.url), "utf8"),
    readFile(new URL("../../components/GlobalPlayer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-player-handoff.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-side-panels.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-types.ts", import.meta.url), "utf8"),
    readGlobalStyles(),
    readFile(new URL("../../app/player-alignment.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/ui-framework.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/touch-interactions.css", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/player-workspace-split-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/youtube-video-transcript-matrix.mjs", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${playerHandoff}\n${workspaceProjection}\n${workspaceSidePanels}`;

  assert.match(globalPlayer, /export function ExpandedPlayerSurface/);
  assert.match(globalPlayer, /className=\{`\$\{className\} expanded-player-surface\$\{youtubeVideoId \? " is-youtube" : ""\}`\}/);
  assert.match(globalPlayer, /return <ExpandedPlayerSurface/);
  assert.match(provider, /duration: number;/);
  assert.match(provider, /settingsOpen: boolean;/);
  assert.match(provider, /openSettings: \(\) => void;/);
  assert.match(provider, /openTranscript: \(episode\?: PlayerEpisode\) => boolean \| void;/);
  assert.match(provider, /usePlayerOverlays\(\)/);
  assert.doesNotMatch(provider, /settingsReturnFocusRef|drawerTriggerRef|hotkeysTriggerRef|expandedTriggerRef/);
  assert.match(overlays, /settingsReturnFocusRef\.current = document\.activeElement instanceof HTMLElement/);
  assert.match(overlays, /trigger\?\.isConnected && trigger !== document\.body/);
  assert.match(overlays, /const closeSurfacesForNavigation[\s\S]*hideSettingsImmediately\(\);[\s\S]*setExpanded\(false\);[\s\S]*hideQueue\(\)/s);
  assert.match(provider, /const target = episode \?\? current;/);
  assert.match(provider, /const observedTime = target\.media\?\.kind === "youtube"[\s\S]*?audioRef\.current\?\.currentTime \?\? currentTime/);
  assert.match(provider, /buildPlayerTranscriptDestination\([\s\S]*?seconds: observedTime,[\s\S]*?useSplitLayout: window\.matchMedia\(PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY\)\.matches/s);
  assert.match(provider, /const currentDestination = `\$\{window\.location\.pathname\}\$\{window\.location\.search\}`;/);
  assert.match(provider, /if \(currentDestination === destination\) return true;/);
  assert.match(provider, /router\.push\(destination, \{ scroll: false \}\);/);
  const openTranscriptSource = provider.match(/const openTranscript = useCallback\([\s\S]*?\n {2}\}, \[closeSurfacesForNavigation, current, currentTime, router\]\);/)?.[0] ?? "";
  assert.match(openTranscriptSource, /const observedTime =/);
  assert.doesNotMatch(openTranscriptSource, /window\.location\.(?:assign|replace)|window\.location\.href\s*=/);
  assert.doesNotMatch(openTranscriptSource, /playEpisode\(|\.pause\(\)|removeAttribute\("src"\)/);

  assert.doesNotMatch(workspaceSidePanels, /player\.current \?\? asPlayerEpisode|fallbackTime|<ExpandedPlayerSurface/);
  assert.match(workspaceSidePanels, /return <WorkspacePlayerPanelSurface swap=\{swap\} \/>/);
  assert.match(workspace, /const registerWorkspaceTranscriptHandler = player\.registerWorkspaceTranscriptHandler;/);
  assert.match(workspace, /registerWorkspaceTranscriptHandler\(openTranscript\)/);
  assert.match(provider, /onOpenQueue=\{openQueueDrawer\}/);
  assert.match(provider, /onOpenSettings=\{openSettings\}/);
  assert.match(provider, /onOpenTranscript=\{openPlayerSurfaceTranscript\}/);
  assert.match(playerHandoff, /const openPlayerTranscript = useCallback/);
  assert.match(workspace, /const targetId = Number\(target\.id\);[\s\S]*?targetId !== episodeId[\s\S]*player\.openTranscript\(\{ \.\.\.target, id: targetId \}\)/s);
  assert.match(workspace, /requestTranscriptLocate\(safeSeconds\)/);
  assert.match(workspace, /selectWorkspaceTab\("transcript"\)/);
  assert.match(workspaceProjection, /visibleTabs:[\s\S]*?activeWorkspaceMode === "transcript"[\s\S]*?tabs\.filter/);
  assert.doesNotMatch(`${workspace}\n${episodeTypes}`, /PlayerPaneTab|playerPaneTab|setPlayerPaneTab/);
  assert.doesNotMatch(workspace, /workspace-player-body|workspace-player-episode|workspace-player-tabs|workspace-player-close/);
  assert.doesNotMatch(workspace, /↶|↷|▶|Ⅱ|✂|▥|◎|☷/);

  assert.doesNotMatch(`${css}\n${touchCss}`, /workspace-player-body|workspace-player-episode|workspace-player-tabs|workspace-player-close/);
  assert.match(playerCss, /\.workspace-player-card\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*296px;[^}]*margin:\s*48px 0 0;[^}]*padding:\s*12px 0 0;[^}]*border-radius:\s*12px;[^}]*backdrop-filter:\s*blur\(24px\) saturate\(1\.5\)/s);
  assert.match(playerCss, /\.workspace-player-card\.expanded-player-surface\s*\{[^}]*min-height:\s*296px;[^}]*padding:\s*12px 0 0/s);
  assert.match(playerCss, /\.workspace-player-card\.stable-workspace-player\s*\{[^}]*position:\s*fixed;[^}]*top:\s*48px;[^}]*animation:\s*none/s);
  assert.match(playerCss, /\.expanded-player-actions\s*\{[^}]*height:\s*100px;[^}]*justify-content:\s*flex-start;[^}]*gap:\s*16px/s);
  assert.match(frameworkCss, /@media \(min-width:\s*1024px\)[\s\S]*?\.episode-layout\.is-split\.mode-player\s*\{[^}]*grid-template-columns:\s*624px minmax\(0, 1fr\)/s);
  assert.match(frameworkCss, /\.episode-layout\.is-split\.mode-player\.is-reversed\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 624px/s);

  assert.match(labPackage, /"player-workspace-split-matrix": "node scripts\/player-workspace-split-matrix\.mjs"/);
  for (const width of [320, 390, 768, 1024, 1440, 2048]) assert.match(matrix, new RegExp(`width: ${width}`));
  assert.match(matrix, /legacyBodyCount/);
  assert.match(matrix, /player title follows route instead of current episode/);
  assert.match(matrix, /long-title card clips its secondary controls/);
  assert.match(matrix, /Settings Escape\/focus restoration failed/);
  assert.match(matrix, /15\/30 second controls toggled playback/);
  assert.match(matrix, /function assertLocateFeedback/);
  assert.match(matrix, /locate did not mark exactly one containing visual block/);
  assert.match(matrix, /locate leaked the located class onto a sentence/);
  assert.match(matrix, /locate rendered a persistent underline or outline/);
  assert.match(matrix, /locate feedback did not clear after about two seconds/);
  assert.match(matrix, /same-episode Transcript changed paused media state/);
  assert.match(matrix, /cross-route Transcript destination is/);
  assert.match(matrix, /player split does not retain all seven left tabs/);
  assert.match(matrix, /Queue close did not restore its workspace trigger focus/);
  assert.match(matrix, /player split triggered AI\/ASR\/process requests/);
  assert.match(labPackage, /"youtube-video-transcript-matrix": "node scripts\/youtube-video-transcript-matrix\.mjs"/);
  for (const width of [320, 390, 768, 1024, 1440, 2048]) assert.match(youtubeMatrix, new RegExp(`width: ${width}`));
  assert.match(youtubeMatrix, /hidden video stopped or reset playback/);
  assert.match(youtubeMatrix, /compact to expanded replaced the YouTube player instance/);
  assert.match(youtubeMatrix, /expanded to compact replaced the YouTube player instance/);
  assert.match(youtubeMatrix, /compact to player split replaced the YouTube player instance/);
  assert.match(youtubeMatrix, /right Transcript replaced the player-split YouTube instance/);
  assert.match(youtubeMatrix, /Transcript timestamp did not seek video/);
  assert.match(youtubeMatrix, /right Transcript did not locate video time/);
  assert.match(youtubeMatrix, /video\/transcript flow triggered paid processing/);
  assert.match(youtubeMatrix, /timedSpanCount/);
  assert.match(youtubeMatrix, /visualTimeCount/);
  assert.match(youtubeMatrix, /microBlocksWithoutSpeaker/);
  assert.match(youtubeMatrix, /visual blocks were not separated from timed spans/);
  assert.match(youtubeMatrix, /playback time did not advance the sentence-level active state/);
  assert.match(youtubeMatrix, /restore-follow did not return the active sentence to the safe transcript reading area/);
  assert.match(youtubeMatrix, /active\.top >= sticky\.bottom \+ 60/);
});

test("ships a mobile touch contract for tap, swipe, drag, and overlay isolation", async () => {
  const [layout, touchCss, playerTouchCss, responsiveCss, transcriptCss] = await Promise.all([
    readFile(new URL("../../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/touch-interactions.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/player-touch.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/responsive-system.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/episode-transcript.css", import.meta.url), "utf8"),
  ]);

  assert.match(layout, /touch-interactions\.css/);
  assert.match(layout, /import "\.\/player-touch\.css"/);
  assert.match(touchCss, /touch-action:\s*manipulation/);
  assert.match(touchCss, /touch-action:\s*pan-x/);
  assert.match(touchCss, /touch-action:\s*pan-y/);
  assert.match(touchCss, /scroll-snap-type:\s*x proximity/);
  assert.match(touchCss, /overscroll-behavior-inline:\s*contain/);
  assert.match(touchCss, /body:has\(\.modal-backdrop\)[\s\S]*overflow:\s*hidden/s);
  assert.match(touchCss, /@media \(hover:\s*none\)/);
  assert.match(touchCss, /@media \(max-width:\s*900px\)[\s\S]*min-height:\s*44px/s);
  assert.match(touchCss, /\.language-switch button\s*\{[^}]*min-width:\s*44px/s);
  assert.doesNotMatch(touchCss, /\.library-tabs|\.library-toolbar/);
  assert.doesNotMatch(touchCss, /\.global-player \.(?:player-play|locate-button|clip-button|queue-button)/);
  assert.doesNotMatch(touchCss, /\.player-drawer|\.drawer-queue|\.global-player \.compact-player-title/);
  // Queue owns its reference-sized drag control; global touch rules must not widen it.
  assert.doesNotMatch(playerTouchCss, /\.player-drawer \.queue-drag-handle[\s\S]*min-width:\s*44px/s);
  assert.match(playerTouchCss, /\.player-drawer \.queue-now-card[\s\S]*min-height:\s*44px/s);
  assert.match(playerTouchCss, /body:has\(\.player-drawer\)[\s\S]*overflow:\s*hidden/s);
  assert.match(responsiveCss, /--compact-player-height:\s*56px/);
  assert.match(transcriptCss, /\.transcript-turn-copy > span\s*\{[^}]*user-select:\s*text/s);
});
