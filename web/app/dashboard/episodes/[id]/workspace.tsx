"use client";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";
import { useRequireMember } from "../../../../features/accounts/member-action";
import { loginUrl } from "../../../../features/accounts/hosted-mode";
import { episodeCoverUrl } from "../../../../lib/episode-presentation";
import { betaReadOnly } from "../../../../features/beta/beta-mode";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DownloadDialog } from "../../../../features/offline/download-dialog";
import { browserOffline } from "../../../../features/offline/browser-offline-store";
import { useLanguage } from "../../../../components/LanguageProvider";
import { usePlayer } from "../../../../components/PlayerProvider";
import { useDashboardScrollChrome } from "../../../../components/DashboardScrollChrome";
import type {
  EpisodeDetail,
  WorkspaceMode,
  WorkspaceTab,
} from "./episode-types";
import { EpisodeAddToListDialog } from "./episode-add-to-list-dialog";
import { EpisodeActionNotice } from "./episode-action-notice";
import { EpisodeExportDialog } from "./episode-export-dialog";
import { EpisodeTranslateDialog } from "./episode-translate-dialog";
import {
  EpisodeProcessConfirmDialog,
  EpisodeUnprocessedState,
} from "./episode-unprocessed-state";
import { EpisodeChat } from "./episode-chat";
import { EpisodeWorkspaceLoading } from "./episode-workspace-loading";
import { useWorkspaceTranscriptSync } from "../../../../features/workspace/use-workspace-transcript-sync";
import { useEpisodeProcessing } from "./use-episode-processing";
import { useEpisodeUnlock } from "./use-episode-unlock";
import { useEpisodeTranslations } from "./use-episode-translations";
import { useEpisodeWorkspaceData } from "./use-episode-workspace-data";
import { useEpisodeAIActions } from "./use-episode-ai-actions";
import { useWorkspaceScrollHandoff } from "./use-workspace-scroll-handoff";
import { useWorkspaceNavigation } from "./use-workspace-navigation";
import { useWorkspaceTabScrollMemory } from "./use-workspace-tab-scroll-memory";
import { useEpisodeWorkspaceActions } from "./use-episode-workspace-actions";
import { EpisodeWorkspaceHeader } from "./episode-workspace-header";
import { EpisodeWorkspaceActions } from "./episode-workspace-actions";
import { EpisodeWorkspaceContent } from "./episode-workspace-content";
import { EpisodeWorkspaceToolsDialog } from "./episode-workspace-tools-dialog";
import {
  asPlayerEpisode,
  WorkspacePlayerPanel,
  WorkspaceTranscriptPanel,
} from "./episode-workspace-side-panels";
import { useEpisodeWorkspaceOverlays } from "./use-episode-workspace-overlays";
import {
  useEpisodePlaybackClock,
  useEpisodePlayerHandoff,
} from "./use-episode-player-handoff";
import { useEpisodeWorkspaceProjection } from "./use-episode-workspace-projection";
import { EpisodeRelatedSection } from "./episode-related-section";
import { usePublishWorkspaceAvailability } from "../../../../features/workspace/use-workspace-availability";
import { EpisodeWorkspaceFrame } from "./episode-workspace-frame";
import { useEpisodeSpeakers } from "./transcript/use-episode-speakers";

import { episodeWorkspaceTabs } from "./episode-workspace-tabs";

export default function EpisodeWorkspace({ episodeId, initialPublic }: { episodeId: number; initialPublic?: EpisodeDetail }) {
  const guest = usePublicBrowsing();
  const requireMember = useRequireMember();
  const requestSignIn = () => window.location.assign(loginUrl(`${window.location.pathname}${window.location.search}`));
  const [downloadOpen, setDownloadOpen] = useState(false);
  const { text } = useLanguage();
  const player = usePlayer();
  const tabs = useMemo(() => episodeWorkspaceTabs(text), [text]);
  const {
    closeExport,
    closeMoreMenu,
    closeTools,
    closeTranslate,
    dismissNotice,
    exportDialogKey,
    exportPresence,
    exportTriggerRef,
    listTriggerRef,
    moreMenuRef,
    moreMounted,
    moreOpen,
    morePresence,
    moreTriggerRef,
    moveMoreMenuFocus,
    notify,
    notifyError,
    notice,
    openExport,
    openMoreMenu,
    openTranslate,
    toolsOpen,
    translateDialogKey,
    translatePresence,
    translateTriggerRef,
  } = useEpisodeWorkspaceOverlays();
  const heroRef = useRef<HTMLElement>(null);
  const heroTitleRef = useRef<HTMLHeadingElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const stickyNavRef = useRef<HTMLDivElement>(null);
  const queueScrollHandoffRef = useRef<(mode: WorkspaceMode, explicitAnchor?: HTMLElement | null) => void>(() => undefined);
  const queueScrollHandoff = useCallback((mode: WorkspaceMode, explicitAnchor?: HTMLElement | null) => {
    queueScrollHandoffRef.current(mode, explicitAnchor);
  }, []);
  // Same late-binding bridge as queueScrollHandoff: navigation is created
  // before the scroll owners it reports to.
  const rememberTabScrollRef = useRef<(from: WorkspaceTab, to: WorkspaceTab) => void>(() => undefined);
  const rememberTabScroll = useCallback((from: WorkspaceTab, to: WorkspaceTab) => {
    rememberTabScrollRef.current(from, to);
  }, []);
  const [transcriptFollowPlayback, setTranscriptFollowPlayback] = useWorkspaceTranscriptSync();
  const {
    detail,
    mergeDetail,
    refreshDetail,
    setDetail,
  } = useEpisodeWorkspaceData({
    episodeId, initialPublic,
    onError: notifyError,
  });
  usePublishWorkspaceAvailability(episodeId, detail ? Boolean(detail.quality.workspace_ready) : notice?.kind === "error" ? false : undefined);
  const refreshUnlockedDetail = useCallback(async () => {
    await refreshDetail();
    dismissNotice();
  }, [refreshDetail, dismissNotice]);
  const { unlocking, unlock } = useEpisodeUnlock(episodeId, notifyError, text("解锁失败，请重试。", "Could not unlock this episode."), refreshUnlockedDetail);
  const playbackClock = useEpisodePlaybackClock(episodeId);
  const activeTime = playbackClock.activeTime;
  const {
    activeWorkspaceMode,
    closeSplitWorkspace,
    consumeTranscriptLocate,
    effectiveWorkspaceTab,
    panesReversed,
    requestedTime,
    requestTranscriptLocate,
    routeWorkspaceMode,
    selectWorkspaceMode,
    selectWorkspaceTab,
    togglePanesReversed,
    transcriptLocateTarget,
  } = useWorkspaceNavigation({ episodeId, workspaceReady: detail ? Boolean(detail.quality.workspace_ready) : undefined, activeTime, queueScrollHandoff, onBeforeTabChange: rememberTabScroll });


  const {
    locateTranscript,
    openPlayerTranscript,
    seek,
  } = useEpisodePlayerHandoff({
    episodeId,
    detail,
    requestedTime,
    playbackClock,
    requestTranscriptLocate,
    selectWorkspaceMode,
    selectWorkspaceTab,
  });

  const {
    assignList,
    clipExcerpt,
    closeListPicker,
    createList,
    createSentenceClip,
    deleteClip,
    deleteHighlight,
    exportClips,
    listBusy,
    listOpen,
    lists,
    openListPicker,
    queueEpisode,
    refreshLists,
    reviewItem,
    setClipList,
    shareEpisode,
    updateState,
  } = useEpisodeWorkspaceActions({
    episodeId,
    detail,
    setDetail,
    refreshDetail,
    player,
    text,
    notify,
    notifyError,
    listTriggerRef,
  });

  const {
    activeProvider: activeAIProvider,
    busy: aiBusy,
    generate: generateAI,
    providerId: aiProviderId,
  } = useEpisodeAIActions({
    episodeId,
    detail,
    refreshDetail,
    text,
    notify,
    notifyError,
  });

  const episodeChromeContext = useMemo(() => detail ? {
    imageUrl: episodeCoverUrl(detail.episode) || undefined,
    kind: "podcast" as const,
    label: detail.title,
  } : undefined, [detail]);
  const {
    activeLanguageCode: activeTranslationLanguage,
    activeRun: activeTranslationRun,
    activeTranslation,
    displayMode: translationDisplayMode,
    effectiveDisplayMode: effectiveTranslationMode,
    hideTranslation,
    sentenceTranslations,
    sourceLanguage,
    sourceLanguageLabel: sourceLanguageLabels,
    targets: translationTargets,
    toggleTranslationOnly,
    translate: translateEpisode,
    useTranslation,
  } = useEpisodeTranslations({
    episodeId,
    enabled: Boolean(detail && !detail.access?.locked && detail.sentences.length),
    sentences: detail?.sentences || [],
    aiProviderId,
    text,
    notify,
    notifyError,
  });
  const speakerNames = useEpisodeSpeakers(
    episodeId,
    !guest && Boolean(detail?.sentences.length) && (effectiveWorkspaceTab === "transcript" || activeWorkspaceMode === "transcript"),
    notifyError,
  );
  const projection = useEpisodeWorkspaceProjection({
    detail,
    episodeId,
    activeWorkspaceMode,
    tabs,
    activeTime,
    playerCurrentId: player.current?.id,
    playerDurationSeconds: player.current?.durationSeconds,
    playerCurrentTime: player.currentTime,
    playerPlaying: player.playing,
    playerQueueLength: player.queue.length,
    activeTranslation,
    activeTranslationLanguage,
    effectiveTranslationMode,
    sourceLanguage,
    sentenceTranslations,
    speakerNames,
    transcriptLocateTarget,
    onTranscriptLocateConsumed: consumeTranscriptLocate,
    transcriptFollowPlayback,
    onTranscriptFollowPlaybackChange: setTranscriptFollowPlayback,
    seek,
    createClip: createSentenceClip,
    onMessage: notify,
  });
  const workspaceReady = projection?.workspaceReady ?? false;
  const {
    getScrollTarget: getWorkspaceScrollTarget,
    queueScrollHandoff: queueWorkspaceScrollHandoff,
  } = useWorkspaceScrollHandoff({ activeWorkspaceMode, routeWorkspaceMode });
  useEffect(() => {
    queueScrollHandoffRef.current = queueWorkspaceScrollHandoff;
    return () => {
      queueScrollHandoffRef.current = () => undefined;
    };
  }, [queueWorkspaceScrollHandoff]);
  const { rememberTabScroll: rememberWorkspaceTabScroll } = useWorkspaceTabScrollMemory({
    effectiveWorkspaceTab,
    getScrollTarget: getWorkspaceScrollTarget,
    stickyNavRef,
  });
  useEffect(() => {
    rememberTabScrollRef.current = rememberWorkspaceTabScroll;
    return () => {
      rememberTabScrollRef.current = () => undefined;
    };
  }, [rememberWorkspaceTabScroll]);
  const closeScrollSensitiveMenu = useCallback(() => closeMoreMenu(), [closeMoreMenu]);

  useDashboardScrollChrome({
    context: episodeChromeContext,
    enabled: Boolean(detail),
    getScrollTarget: getWorkspaceScrollTarget,
    goTopInclusive: true,
    goTopThreshold: 72,
    onContextVisibilityChange: closeScrollSensitiveMenu,
    secondaryStickyAnchorRef: workspaceReady ? stickyNavRef : undefined,
    stickyAnchorRef: actionsRef,
    titleAnchorRef: heroTitleRef,
  });

  const handleProcessingEpisodeUpdated = useCallback((nextDetail: EpisodeDetail) => {
    mergeDetail(nextDetail);
  }, [mergeDetail]);

  const {
    job: processingJob,
    starting: processingStarting,
    completing: processingCompleteLoading,
    requestConfirmation: requestProcessConfirmation,
    retryAI,
    confirmation: processConfirmation,
  } = useEpisodeProcessing({
    episodeId,
    text,
    onEpisodeUpdated: handleProcessingEpisodeUpdated,
    onError: notifyError,
    onNoticeDismiss: dismissNotice,
  });

  if (!detail || !projection) return <EpisodeWorkspaceFrame mode={notice?.kind === "error" ? "content" : activeWorkspaceMode} reversed={panesReversed}><EpisodeWorkspaceLoading tabs={tabs} selectMode={selectWorkspaceMode} swap={togglePanesReversed} mode={activeWorkspaceMode} message={notice?.message} error={notice?.kind === "error"} /></EpisodeWorkspaceFrame>;
  const { episode, state, quality } = detail;
  const {
    displayedMindmap,
    displayedMindmapOutline,
    episodeChatReady,
    isCurrentEpisode,
    isInPlaybackQueue,
    isYouTubeEpisode,
    playbackDuration,
    playbackPosition,
    transcriptReaderProps,
    visibleTabs,
  } = projection;
  return (
    <EpisodeWorkspaceFrame mode={activeWorkspaceMode} reversed={panesReversed} ready>
    <EpisodeActionNotice notice={notice} onDismiss={dismissNotice} />
    {downloadOpen ? <DownloadDialog port={browserOffline} draft={{ episode: detail.episode,
      text: detail.sentences.length || detail.ai.knowledge ? { sentences: detail.sentences, knowledge: detail.ai.knowledge ?? null } : null,
      translations: translationTargets, canDownloadAudio: detail.media.kind === "audio" && detail.quality.can_stream }}
      onClose={() => setDownloadOpen(false)} onSaved={() => { setDownloadOpen(false); notify(text("节目已下载", "Episode downloaded")); }} /> : null}
    <div className={player.current ? "episode-workspace has-player" : "episode-workspace"}>
      <EpisodeWorkspaceHeader detail={detail} heroRef={heroRef} heroTitleRef={heroTitleRef} completed={Boolean(state.completed)} isYouTubeEpisode={isYouTubeEpisode} isCurrentEpisode={isCurrentEpisode} isInPlaybackQueue={isInPlaybackQueue} playbackDuration={playbackDuration} playbackPosition={playbackPosition} />

      <div ref={actionsRef} className="episode-primary-actions">
        <EpisodeWorkspaceActions
          guest={guest}
          readOnly={betaReadOnly}
          onDownload={() => { if (requireMember()) setDownloadOpen(true); }}
          detail={detail}
          isCurrentEpisode={isCurrentEpisode}
          playing={player.playing}
          activeTranslationRun={activeTranslationRun}
          morePresence={morePresence}
          moreMounted={moreMounted}
          moreOpen={moreOpen}
          exportTriggerRef={exportTriggerRef}
          translateTriggerRef={translateTriggerRef}
          moreTriggerRef={moreTriggerRef}
          moreMenuRef={moreMenuRef}
          onQueueEpisode={queueEpisode}
          onUpdateState={updateState}
          onOpenListPicker={openListPicker}
          onOpenExport={openExport}
          onOpenTranslate={openTranslate}
          onShareEpisode={shareEpisode}
          onCloseMoreMenu={closeMoreMenu}
          onOpenMoreMenu={openMoreMenu}
          onMoveMoreMenuFocus={moveMoreMenuFocus}
          onTogglePlay={player.togglePlay}
          onPlay={() => player.playEpisode(asPlayerEpisode(detail))}
        />
      </div>
      {workspaceReady ? <EpisodeWorkspaceContent
        previewSignInHref={guest ? loginUrl(`/dashboard/episodes/${episodeId}?tab=${effectiveWorkspaceTab}`) : undefined}
        detail={detail}
        activeWorkspaceMode={activeWorkspaceMode}
        effectiveWorkspaceTab={effectiveWorkspaceTab}
        visibleTabs={visibleTabs}
        stickyNavRef={stickyNavRef}
        selectWorkspaceTab={selectWorkspaceTab}
        selectWorkspaceMode={selectWorkspaceMode}
        displayedMindmap={displayedMindmap}
        displayedMindmapOutline={displayedMindmapOutline}
        activeTranslation={activeTranslation}
        effectiveTranslationMode={effectiveTranslationMode}
        transcriptReaderProps={transcriptReaderProps}
        processingJob={processingJob}
        lists={lists}
        onDeleteClip={deleteClip}
        onExportClips={exportClips}
        onOpenClipLists={refreshLists}
        onPlayClip={(clip) => player.startClipReview([reviewItem(clip)])}
        onReviewAllClips={() => player.startClipReview(detail.clips.map(reviewItem))}
        onSetClipList={setClipList}
        clipExcerpt={clipExcerpt}
        onDeleteHighlight={deleteHighlight}
        onHighlightNotice={(message, kind) => kind === "error" ? notifyError(message) : notify(message)}
        seek={seek}
        locateTranscript={locateTranscript}
        onMindmapDownload={guest ? () => { requireMember(); } : undefined}
        requestProcessConfirmation={requestProcessConfirmation}
      /> : <EpisodeUnprocessedState
        title={detail.title}
        description={episode.description}
        descriptionHtml={episode.description_html}
        plainText={detail.media.kind === "youtube"}
        duration={episode.duration_seconds}
        seek={seek}
        transcriptReady={quality.has_corrected}
        completing={processingCompleteLoading}
        processingJob={processingJob}
        starting={processingStarting}
        text={text}
        onRequestProcess={(trigger) => requestProcessConfirmation(trigger, "draft", true)}
        onRetry={quality.has_corrected
          ? retryAI
          : (trigger) => requestProcessConfirmation(trigger, "draft", true)}
        unlock={detail.access?.locked ? { cost: detail.access.unlock_cost, unlocking, onUnlock: unlock, preview: detail.access.preview, loginRequired: guest } : undefined}
      />}

      <EpisodeRelatedSection items={detail.related} />
      {episodeChatReady && !guest && !betaReadOnly ? <EpisodeChat
        key={episodeId}
        episodeId={episodeId}
        episodeTitle={detail.title}
        providerId={aiProviderId}
        onLocate={locateTranscript}
      /> : null}

      <EpisodeAddToListDialog
        open={listOpen}
        episode={{ title: episode.title, imageUrl: episodeCoverUrl(episode) }}
        lists={lists}
        currentListName={state.list_name}
        busy={listBusy}
        text={text}
        onClose={closeListPicker}
        onRefresh={refreshLists}
        onAssign={assignList}
        onCreate={createList}
      />
      {exportPresence !== "unmounted" ? <EpisodeExportDialog key={exportDialogKey} state={exportPresence} episodeId={episodeId} episodeTitle={episode.title} text={text} onClose={closeExport} onRequestSignIn={guest ? requestSignIn : undefined} /> : null}
      <EpisodeProcessConfirmDialog
        open={processConfirmation.open}
        episodeTitle={episode.title}
        duration={episode.duration_seconds}
        asrProfile={processConfirmation.asrProfile}
        aiProvider={processConfirmation.aiProvider}
        loading={processConfirmation.loading}
        busy={processConfirmation.busy}
        error={processConfirmation.error}
        includeAI={processConfirmation.includeAI}
        text={text}
        onCancel={processConfirmation.cancel}
        onConfirm={() => void processConfirmation.confirm()}
      />
      <EpisodeWorkspaceToolsDialog
        open={toolsOpen}
        reviewGate={quality.review_gate}
        activeProvider={activeAIProvider}
        aiBusy={aiBusy}
        aiProviderId={aiProviderId}
        text={text}
        onClose={closeTools}
        onRequestProcess={(trigger, mode) => requestProcessConfirmation(trigger, mode, false)}
        onGenerateAI={(task) => void generateAI(task)}
      />
      {translatePresence !== "unmounted" ? <EpisodeTranslateDialog
        key={translateDialogKey}
        state={translatePresence}
        episodeTitle={episode.title}
        translations={translationTargets}
        sourceLanguageLabel={sourceLanguageLabels}
        activeLanguageCode={activeTranslationLanguage}
        displayMode={translationDisplayMode}
        text={text}
        onClose={closeTranslate}
        onRequestSignIn={guest ? requestSignIn : undefined}
        onTranslate={(languageCode) => void translateEpisode(languageCode)}
        onUse={useTranslation}
        onToggleHidden={hideTranslation}
        onToggleTranslationOnly={toggleTranslationOnly}
      /> : null}
    </div>
    {activeWorkspaceMode === "transcript" ? <WorkspaceTranscriptPanel
      {...transcriptReaderProps}
      close={closeSplitWorkspace}
      swap={togglePanesReversed}
    /> : null}
    {activeWorkspaceMode === "player" ? <WorkspacePlayerPanel
      detail={detail}
      activeTime={activeTime}
      openTranscript={openPlayerTranscript}
      swap={togglePanesReversed}
    /> : null}
    </EpisodeWorkspaceFrame>
  );
}
