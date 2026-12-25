import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readPodwiseStyles } from "../support/source-contract.mjs";

test("keeps fast preview separate from the faithful PASS workflow", async () => {
  const [workspaceSource, workspaceActions, workspaceTools, processing, processingState] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-actions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-tools-dialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-processing.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-unprocessed-state.tsx", import.meta.url), "utf8").then(async source => source + "\n" + await readFile(new URL("../../app/dashboard/episodes/[id]/episode-process-confirm-surface.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("../../app/dashboard/episodes/[id]/episode-processing-surface.tsx", import.meta.url), "utf8")),
  ]);
  const workspace = `${workspaceSource}\n${workspaceActions}\n${workspaceTools}`;
  assert.match(workspaceSource, /onRequestProcess=\{\(trigger, mode\) => requestProcessConfirmation\(trigger, mode, false\)\}/);
  assert.match(workspaceTools, /onRequestProcess\(event\.currentTarget, "draft"\)/);
  assert.match(workspaceTools, /onRequestProcess\(event\.currentTarget, "faithful"\)/);
  assert.match(workspaceTools, /快速草稿/);
  assert.match(workspaceTools, /快速草稿不会获得 PASS/);
  assert.match(workspaceTools, /reviewGate === "PASS"/);
  assert.match(processingState, /生成逐字稿/);
  assert.match(processing, /\/api\/episodes\/\$\{episodeId\}\/processing/);
  assert.match(processingState, /transcript-progress-track/);
  assert.match(processing, /onEpisodeUpdated\(nextDetail\);[\s\S]*setLoadedJobKey\(completedJobKey\);/);
  assert.doesNotMatch(workspace, /\/api\/episodes\/\$\{episodeId\}\/process/);
  assert.match(processingState, /确认本集 → 准备音频 → 选定 ASR → 生成时间点/);
  assert.match(processingState, /\[100, text\("完成"/);
  assert.match(workspace, /quality\.can_stream/);
  assert.match(workspace, /在线播放；生成逐字稿时才会下载音频/);
  assert.doesNotMatch(workspace, /disabled=\{!quality\.has_audio\}/);
});

test("locks the Podwise-aligned episode workspace until transcript and AI processing finish", async () => {
  const [workspaceSource, workspaceProjection, workspaceHeader, workspaceActions, workspaceContent, processing, state, notice, css, layout, matrix, actionMatrix, labPackage, processingErrors] = await Promise.all([
    readFile(new URL("../../app/dashboard/episodes/[id]/workspace.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-workspace-projection.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-header.tsx", import.meta.url), "utf8").then(async source => source + "\n" + await readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-header-surface.tsx", import.meta.url), "utf8")),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-actions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-workspace-content.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/use-episode-processing.ts", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-unprocessed-state.tsx", import.meta.url), "utf8").then(async source => source + "\n" + await readFile(new URL("../../app/dashboard/episodes/[id]/episode-process-confirm-surface.tsx", import.meta.url), "utf8") + "\n" + await readFile(new URL("../../app/dashboard/episodes/[id]/episode-processing-surface.tsx", import.meta.url), "utf8")),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-action-notice.tsx", import.meta.url), "utf8").then(async source => source + "\n" + await readFile(new URL("../../app/dashboard/episodes/[id]/episode-action-notice-surface.tsx", import.meta.url), "utf8")),
    readFile(new URL("../../app/episode-unprocessed.css", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-processing-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/scripts/episode-action-feedback-matrix.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../../experiments/ui-reference-lab/package.json", import.meta.url), "utf8"),
    readFile(new URL("../../app/dashboard/episodes/[id]/episode-processing-errors.ts", import.meta.url), "utf8"),
  ]);
  const workspace = `${workspaceSource}\n${workspaceProjection}\n${workspaceHeader}\n${workspaceActions}\n${workspaceContent}`;

  assert.match(workspaceProjection, /workspaceReady: Boolean\(quality\.workspace_ready\)/);
  assert.match(workspace, /secondaryStickyAnchorRef: workspaceReady \? stickyNavRef : undefined/);
  assert.match(workspace, /<div ref=\{actionsRef\} className="episode-primary-actions">[\s\S]*<EpisodeWorkspaceActions/);
  assert.match(workspace, /\{workspaceReady \? <EpisodeWorkspaceContent/);
  assert.match(workspace, /<EpisodeUnprocessedState/);
  assert.doesNotMatch(workspace, /<TranscriptProcessing/);
  assert.match(state, /const processing = starting \|\| Boolean\(processingJob && \["PENDING", "RUNNING"\]\.includes\(processingJob\.status\)\)/);
  assert.match(state, /const failed = processingJob && \["FAILED", "STALE"\]\.includes\(processingJob\.status\)/);
  assert.match(state, /failed && transcriptReady \? text\("重试 AI 处理", "Retry AI processing"\)/);
  assert.match(workspace, /workspaceReady \? <><button ref=\{exportTriggerRef\}/);
  assert.match(workspace, /workspaceReady \? <button role="menuitem"[\s\S]*Mark Unread/);
  assert.match(workspace, /useEpisodeProcessing\(\{/);
  assert.match(processing, /include_ai: intent\.includeAI/);
  assert.match(processing, /asr_profile_id: asrProfile\.id/);
  assert.match(processing, /provider_id: intent\.includeAI \? aiProvider\?\.id : null/);
  assert.match(processing, /confirm_asr: true/);
  assert.match(processing, /episode-\$\{episodeId\}-\$\{crypto\.randomUUID\(\)\}/);
  assert.match(processing, /inFlightRef\.current/);
  assert.match(processing, /planRequestRef\.current !== requestId/);
  assert.match(processing, /api<ASRProfile\[]>\("\/api\/asr\/providers", undefined, validateASRProviderSettingsList\)/);
  assert.match(processing, /api<AIProvider\[]>\("\/api\/ai\/providers", undefined, validateAIProviderSettingsList\)/);
  assert.match(processing, /api<ProcessingJob \| null>\([\s\S]*validateNullableProcessingJobResponse/);
  assert.match(processing, /api<ProcessingJob>\([\s\S]*validateProcessingJobResponse/);
  assert.match(processing, /api<EpisodeDetail>\([\s\S]*validateEpisodeDetailResponse/);
  assert.match(processing, /active_for_tasks\.includes\("episode_processing"\)/);
  assert.match(processing, /provider\.is_active/);
  assert.doesNotMatch(workspace, /confirm_asr: true|\/api\/asr\/providers/);
  assert.match(workspace, /requestProcessConfirmation\(trigger, "draft", true\)/);
  assert.match(workspace, /<EpisodeUnprocessedState[\s\S]*episodeId=\{episodeId\}/);
  assert.match(workspaceProjection, /episodeChatReady: Boolean\([\s\S]*?quality\.has_corrected && detail\.sentences\.length > 0/);
  assert.match(workspace, /\{episodeChatReady && !guest && !betaReadOnly \? <EpisodeChat[\s\S]*episodeId=\{episodeId\}[\s\S]*providerId=\{aiProviderId\}[\s\S]*onLocate=\{locateTranscript\}[\s\S]*\/> : null\}/);
  assert.match(state, /hasn't been requested for processing yet/);
  assert.match(state, /transcriptReady/);
  assert.match(state, /generating_knowledge/);
  assert.match(state, /job\.status === "RUNNING"/);
  assert.match(state, /episode-ai-loading/);
  assert.match(state, /episode-unprocessed-progress-track/);
  assert.match(state, /translateX\(-\$\{100 - progress\}%\)/);
  assert.match(state, /pending processing/);
  assert.match(state, /Estimated progress/);
  assert.match(state, /Writing the final summary/);
  assert.match(state, /name="circle-slash" size=\{32\}/);
  assert.match(state, /name="bot" size=\{16\}/);
  assert.match(state, /<EpisodeShownotes/);
  assert.doesNotMatch(state, /EpisodeASRRunAudit|处理记录|Processing details/);
  assert.match(state, /EpisodeProcessConfirmDialog/);
  assert.match(state, /AI Processing/);
  assert.doesNotMatch(state, /episode-process-identity|episode-process-episode/);
  assert.doesNotMatch(state, /<select/);
  assert.match(state, /section=developer&provider=asr/);
  assert.match(state, /section=developer&provider=llm/);
  assert.match(state, /Audio is sent to/);
  assert.match(state, /Third-party charges may apply/);
  assert.match(state, /Audio is transcribed on this device/);
  assert.doesNotMatch(state, /episode-process-ai-note|raw transcript|UNKNOWN or ACCEPTED|switch keys and retransmit/);
  assert.match(state, /className="episode-process-continue"[\s\S]*className="episode-process-cancel"/s);
  assert.match(state, /document\.body\.style\.overflow = "hidden"/);
  assert.match(state, /event\.key !== "Tab"/);
  assert.match(processing, /optimisticProcessingJob\(episodeId, created\.job_id/);
  assert.match(processing, /setJob\(optimisticProcessingJob\(episodeId, created\.job_id/);
  assert.match(processing, /setConfirmOpen\(false\);[\s\S]*onNoticeDismiss\(\);/);
  assert.match(processing, /autoStartRef\.current = true/);
  assert.match(processing, /setStarting\(true\)/);
  assert.match(processing, /starting,/);
  assert.match(state, /starting = false/);
  assert.match(workspaceSource, /starting=\{processingStarting\}/);
  assert.match(processing, /setJob\(next\);\s*again = \["PENDING", "RUNNING"\]/);
  assert.doesNotMatch(processing, /setInterval/);
  assert.match(processing, /signal: controller\.signal/);
  assert.match(processingErrors, /request outcome is unknown after transport failure/);
  assert.match(processingErrors, /为避免重复计费，系统没有自动重传/);
  assert.match(processingErrors, /Invalid transcript cleanup output/);
  assert.match(processing, /\["FAILED", "STALE"\]\.includes\(next\.status\)/);
  assert.match(processing, /onError\(presentProcessingError\(next\.error_message, text\)\)/);
  assert.match(workspace, /<EpisodeActionNotice notice=\{notice\} onDismiss=\{dismissNotice\} \/>/);
  assert.match(workspace, /isCurrentEpisode \? <span className="episode-playback-meta"/);
  assert.match(workspaceProjection, /const isCurrentEpisode = playerCurrentId === episodeId/);
  assert.match(workspaceProjection, /state\.queued \|\| \(isCurrentEpisode && playerQueueLength > 0\)/);
  assert.match(workspace, /name="headphones" size=\{14\}/);
  assert.match(workspace, /className="episode-playback-progress" max=\{playbackDuration\} value=\{playbackPosition\}/);
  assert.match(workspace, /isInPlaybackQueue \? <span className="episode-queue-meta"/);
  assert.match(workspace, /name="list-end" size=\{14\}/);
  assert.doesNotMatch(workspace, /episode-queue-position/);
  assert.doesNotMatch(workspace, /className="inline-message"/);
  assert.match(notice, /notice\.kind === "error" \? 5000 : 2400/);
  assert.match(notice, /role=\{notice\.kind === "error" \? "alert" : "status"\}/);
  assert.match(state, /event\.key === "Escape"/);
  assert.match(processing, /triggerRef\.current\?\.focus/);
  assert.match(workspaceSource, /<EpisodeUnprocessedState[\s\S]*\/>\}\s*<EpisodeRelatedSection items=\{detail\.related\} \/>/);
  assert.match(css, /\.episode-unprocessed\s*\{[^}]*margin:\s*12px auto 0/s);
  assert.doesNotMatch(css, /^\s*\.episode-unprocessed\s*\{[^}]*padding-bottom/ms);
  assert.match(css, /\.episode-workspace:not\(:has\(\.related-episodes\)\) \.episode-unprocessed\s*\{[^}]*padding-bottom:\s*32px/s);
  assert.match(css, /\.episode-unprocessed-cta\s*\{[^}]*min-height:\s*296px/s);
  assert.match(css, /\.episode-unprocessed-cta\.is-processing\s*\{[^}]*min-height:\s*0/s);
  assert.match(css, /\.episode-unprocessed-icon\s*\{[^}]*flex:\s*0 0 32px[^}]*color:\s*#8a8492/s);
  assert.match(css, /\.episode-unprocessed-cta > button\s*\{[^}]*margin-top:\s*16px/s);
  assert.match(css, /@media \(max-width:\s*900px\)[\s\S]*\.episode-unprocessed\s*\{[^}]*width:\s*min\(672px, calc\(100% - 48px\)\)[^}]*\}[\s\S]*\.episode-unprocessed-cta\s*\{[^}]*min-height:\s*232px/s);
  assert.match(css, /@media \(max-width:\s*360px\)[\s\S]*\.episode-unprocessed-cta\s*\{[^}]*min-height:\s*280px/s);
  assert.match(css, /@media \(max-width:\s*360px\)[\s\S]*\.episode-unprocessed-cta > p\s*\{[^}]*min-height:\s*72px/s);
  assert.match(css, /\.episode-unprocessed-cta > button\s*\{[^}]*min-height:\s*40px/s);
  assert.match(css, /\.episode-process-dialog\s*\{[^}]*gap:\s*16px;[^}]*padding:\s*24px/s);
  assert.match(css, /\.episode-process-actions\s*\{[^}]*grid-template-columns:\s*1fr;[^}]*gap:\s*8px/s);
  const orbitCss = await readFile(new URL("../../components/processing-orbit.module.css", import.meta.url), "utf8");
  assert.match(state, /<ProcessingOrbit className="episode-ai-loading"/);
  assert.match(orbitCss, /\.orbit\s*\{[^}]*width:\s*50px[^}]*height:\s*50px[^}]*linear-gradient\(#9b59b6, #84cdfa, #5ad1cd\)[^}]*spin 1s linear infinite/s);
  assert.match(orbitCss, /\.orbit::after\s*\{[^}]*inset:\s*6px[^}]*background:\s*var\(--surface-paper\)/s);
  assert.match(css, /\.episode-unprocessed-progress-track\s*\{[^}]*height:\s*16px[^}]*background:\s*var\(--surface-muted\)/s);
  assert.match(css, /\.episode-unprocessed-progress-copy > p:first-child\s*\{[^}]*min-height:\s*48px/s);
  assert.match(orbitCss, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.orbit\s*\{[^}]*animation:\s*none/s);
  assert.match(css, /@media \(max-width:\s*600px\)[\s\S]*\.episode-process-dialog\s*\{[^}]*width:\s*100vw[^}]*border-radius:\s*0/s);
  assert.match(labPackage, /"episode-processing-matrix": "node scripts\/episode-processing-matrix\.mjs"/);
  assert.match(labPackage, /"episode-action-feedback-matrix": "node scripts\/episode-action-feedback-matrix\.mjs"/);
  assert.match(matrix, /status === "RUNNING"/);
  assert.match(matrix, /runCompletedWorkspaceHistoricalFailure/);
  assert.match(matrix, /completed workspace mounted a historical processing error/);
  assert.match(matrix, /completed workspace lost its transcript while hiding the historical failure/);
  assert.match(matrix, /Shownotes to Related gap is \$\{state\.terminalGap\}px instead of 64px/);
  assert.match(matrix, /Episode Chat mounted before workspace readiness/);
  assert.match(matrix, /content ends \$\{state\.terminalGap\}px before Related instead of 64px/);
  assert.match(matrix, /runProcessStart/);
  assert.match(matrix, /Escape created a process or audio request/);
  assert.match(matrix, /Cancel created a process or audio request/);
  assert.match(matrix, /backdrop created a process or audio request/);
  assert.match(matrix, /missing ASR left Confirm enabled/);
  assert.match(matrix, /missing LLM left Confirm enabled/);
  assert.match(matrix, /confirmation contains \$\{dialogState\.selectCount\} provider selector/);
  assert.match(matrix, /Shift\+Tab did not wrap focus to Confirm/);
  assert.match(matrix, /double Confirm created/);
  assert.match(matrix, /manual retry changed confirmation_id/);
  assert.match(matrix, /Confirm payload omitted the ASR profile or explicit confirmation/);
  assert.match(matrix, /did not use the active Developer LLM for the full pipeline/);
  assert.match(matrix, /processing state leaked an inline hero notice/);
  assert.match(matrix, /processing history control is visible/);
  assert.match(matrix, /hidden history state made unexpected requests/);
  assert.match(matrix, /\["succeeded", "failed", "stopped-unknown", "stopped-accepted"\]/);
  assert.match(matrix, /processing history panel is mounted/);
  assert.match(matrix, /process start leaked an inline hero notice/);
  assert.match(matrix, /progress track is not 16px high/);
  assert.match(matrix, /content starts \$\{state\.gap\}px after the tabs/);
  assert.match(matrix, /const tabs = \["摘要", "思维导图", "逐字稿", "片段", "关键词", "高亮", "节目说明"\]/);
  assert.match(actionMatrix, /Play Next created a notice instead of using persistent queue state/);
  assert.match(actionMatrix, /Star created a transient notice/);
  assert.match(actionMatrix, /Mark Complete created a transient notice/);
  assert.match(actionMatrix, /failed state update did not create a fixed alert notice/);
  assert.match(actionMatrix, /error notice did not dismiss after its timeout/);
  assert.match(actionMatrix, /has overlapping action buttons/);
  assert.match(actionMatrix, /has blocked action centers/);
  assert.match(actionMatrix, /desktop-pressure-1089/);
  assert.match(actionMatrix, /desktop-pressure-1090/);
  assert.match(actionMatrix, /horizontal overflow/);
  const alignment = await readPodwiseStyles();
  assert.match(alignment, /@media \(max-width:\s*639px\)[\s\S]*\.episode-identity h1\s*\{[^}]*-webkit-line-clamp:\s*2/s);
  assert.match(alignment, /@media \(min-width:\s*1024px\)[\s\S]*\.episode-primary-actions \.episode-actions > \.episode-action-group:first-child\s*\{[^}]*overflow:\s*visible/s);
  assert.match(alignment, /@media \(max-width:\s*639px\)[\s\S]*\.episode-primary-actions \.action-menu\s*\{[^}]*left:\s*calc\(50% \+ 1px\)/s);
  assert.match(layout, /episode-unprocessed\.css/);
});
