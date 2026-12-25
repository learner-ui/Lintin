import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import { useDashboardScrollChrome } from '../../../../web/components/DashboardScrollChrome';
import { EpisodeWorkspaceFrame } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-frame';
import { EpisodeWorkspaceLoading } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-loading';
import { episodeWorkspaceTabs } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-tabs';
import { EpisodeWorkspaceHeaderSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-header-surface';
import { EpisodeWorkspaceActions } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-actions';
import { EpisodeActionNoticeSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-action-notice-surface';
import { useEpisodeWorkspaceOverlays } from '../../../../web/app/dashboard/episodes/[id]/use-episode-workspace-overlays';
import { useEpisodeASR } from '../asr/use-episode-asr';
import { useDeviceReadState } from './use-device-read-state';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { useMobileQuantizedEpisodePosition, type MobilePlayerClockStore } from '../player/mobile-player-clock';
import { idlePlayer } from '../player/player-contract';
import { deviceEpisodeExport, deviceLibraryState, shareDeviceEpisode } from '../library/native-library';
import { EpisodeExportDialogSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-export-dialog-surface';
import { episodeOpening } from './episode-opening';
import { DeviceEpisodeUnprocessed } from './DeviceEpisodeUnprocessed';
import { useDeviceEpisodeProcessing } from './use-device-episode-processing';
import { useDeviceWorkspaceNavigation } from './use-device-workspace-navigation';
import { useTranscriptDocument } from '../asr/use-transcript-document';
import { useWorkspaceTabScrollMemory } from '../../../../web/app/dashboard/episodes/[id]/use-workspace-tab-scroll-memory';
import type { WorkspaceTab, WorkspaceMode } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import { DeviceEpisodeContent } from './DeviceEpisodeContent';
import { useWorkspaceTranscriptSync } from '../../../../web/features/workspace/use-workspace-transcript-sync';
import { usePublishWorkspaceAvailability } from '../../../../web/features/workspace/use-workspace-availability';
import { useWorkspaceScrollHandoff } from '../../../../web/app/dashboard/episodes/[id]/use-workspace-scroll-handoff';
import { WorkspaceTranscriptPanelSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-panel-surfaces';
import { NativeTranscriptReader, type TranscriptLiveClockBinding } from '../asr/NativeTranscriptReader';
import { DeviceEpisodePlayerPanel } from './DeviceEpisodePlayerPanel';
import { useDeviceEpisodeClock } from './use-device-episode-clock';
import { useEpisodeKnowledge } from '../knowledge/use-episode-knowledge';
import { DeviceKnowledgeContent } from '../knowledge/DeviceKnowledgeContent';
import { DeviceEpisodeChat } from '../chat/DeviceEpisodeChat';
import { useEpisodeListPicker } from '../lists/use-episode-list-picker';
import { EpisodeAddToListDialog } from '../../../../web/app/dashboard/episodes/[id]/episode-add-to-list-dialog';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { WORKSPACE_DESKTOP_MEDIA_QUERY } from '../../../../web/features/workspace/workspace-layout-preference';
import { createOptimisticSequencer } from '../../../../web/features/optimistic/optimistic-mutation';
import '../../../../web/app/episode-unprocessed.css';
import '../../../../web/app/episode-workspace-loading.css';
import '../../../../web/app/dashboard/episodes/[id]/episode-translation-display.css';
// Settings › Content Font Size scales episode reading output, as web/app/dashboard/episodes/[id]/layout.tsx loads it.
import '../../../../web/app/dashboard/episodes/[id]/episode-reading-size.css';
import type { DeviceClip } from '../clips/clip-client';
import { nativeClips } from '../clips/native-clips';
import { DeviceEpisodeClips } from '../clips/DeviceEpisodeClips';
import { useDeviceClipCreation } from '../clips/use-device-clip-creation';
import { useEpisodeTranslationState } from '../../../../web/app/dashboard/episodes/[id]/use-episode-translation-state';
import { EpisodeTranslateDialog } from '../../../../web/app/dashboard/episodes/[id]/episode-translate-dialog';
import { useDeviceTranslationPorts } from '../knowledge/DeviceEpisodeTranslation';
import { EpisodeRelatedSection } from '../../../../web/app/dashboard/episodes/[id]/episode-related-section';
import { deleteCloudHighlight, fetchCloudEpisodeDetail, unlockCloudEpisode } from '../cloud/cloud-episode-detail';
import { activeCloudScope } from '../cloud/cloud-client';
import { isCloudUploadStreamable } from '../cloud/cloud-library-mappers';
import {
  evictEpisodeRamCaches,
  MAX_EPISODE_CLIPS_CACHE,
  readCachedEpisodeClips as readScopedEpisodeClips,
  writeCachedEpisodeClips as writeScopedEpisodeClips,
} from './episode-ram-caches';
import type { LibraryUserState } from '../library/library-user-state';
import { recordUnlockedEpisodeDetail } from '../library/native-library';
import { patchCachedPodcastEpisodeReady } from '../podcasts/native-podcast-catalog';

export { MAX_EPISODE_CLIPS_CACHE };

const LiveEpisodeWorkspaceHeader = memo(function LiveEpisodeWorkspaceHeader({
  episodeID,
  clock,
  fallbackPosition,
  ...props
}: Omit<ComponentProps<typeof EpisodeWorkspaceHeaderSurface>, 'playbackPosition'> & {
  episodeID: number;
  clock: MobilePlayerClockStore;
  fallbackPosition: number;
}) {
  const quantized = useMobileQuantizedEpisodePosition(clock, episodeID, props.isCurrentEpisode);
  return (
    <EpisodeWorkspaceHeaderSurface
      {...props}
      playbackPosition={props.isCurrentEpisode ? quantized : fallbackPosition}
    />
  );
});

function readCachedEpisodeClips(episodeID: number): DeviceClip[] {
  return readScopedEpisodeClips(activeCloudScope() ?? 'local', episodeID);
}

function writeCachedEpisodeClips(episodeID: number, items: DeviceClip[]): void {
  writeScopedEpisodeClips(activeCloudScope() ?? 'local', episodeID, items);
}

export function DeviceEpisodeWorkspace({ episodeID }: { episodeID: number }) {
  const asr = useEpisodeASR(episodeID);
  const { text } = useLanguage();
  const listPicker = useEpisodeListPicker(episodeID, asr.refresh);
  const listTrigger = useRef<HTMLElement | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const unlockPending = useRef(false);
  const [clips, setClipsState] = useState<DeviceClip[]>(() => readCachedEpisodeClips(episodeID));
  const setClips: React.Dispatch<React.SetStateAction<DeviceClip[]>> = useCallback(updater => {
    setClipsState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      writeCachedEpisodeClips(episodeID, next);
      return next;
    });
  }, [episodeID]);
  const [optimisticQueuedEpisodeID, setOptimisticQueuedEpisodeID] = useState<number | null>(null);
  const stateSequencer = useRef(createOptimisticSequencer());
  const queueSequencer = useRef(createOptimisticSequencer());
  const committedUserStateRef = useRef<{ episodeID: number; userState: LibraryUserState } | null>(null);
  useEffect(() => {
    if (asr.episode?.id === episodeID && asr.episode.userState && committedUserStateRef.current?.episodeID !== episodeID) {
      committedUserStateRef.current = { episodeID, userState: asr.episode.userState };
    }
  }, [asr.episode, episodeID]);
  useEffect(() => {
    setClipsState(readCachedEpisodeClips(episodeID));
    setOptimisticQueuedEpisodeID(null);
    const stateTx = stateSequencer.current;
    const queueTx = queueSequencer.current;
    return () => {
      stateTx.abortAll();
      queueTx.abortAll();
    };
  }, [episodeID]);
  const knowledge = useEpisodeKnowledge(episodeID, asr.state?.transcriptRevision);
  const refreshTranscript = asr.refresh;
  const correctedAvailable = knowledge.state?.sourceKind === 'transcript_corrected_ai';
  const displayedSource = asr.state?.transcript;
  const displayedProjection = displayedSource?.sourceKind
    ? displayedSource.sourceKind === 'transcript_corrected' : displayedSource?.projectionID;
  useEffect(() => {
    if (correctedAvailable && !displayedProjection) refreshTranscript();
  }, [correctedAvailable, displayedProjection, refreshTranscript]);
  const { playback, queue } = useMobilePlayback();
  const current = playback.state.episodeID === episodeID;
  const { activeTime: fallbackActiveTime, setFallbackTime } = useDeviceEpisodeClock(episodeID, asr.episode?.positionSeconds, idlePlayer);
  const getActiveTime = useCallback(
    () => (current ? playback.getPosition() : fallbackActiveTime),
    [current, fallbackActiveTime, playback],
  );
  const rememberTabScrollRef = useRef<(from: WorkspaceTab, to: WorkspaceTab) => void>(() => {});
  const rememberTabScroll = useCallback((from: WorkspaceTab, to: WorkspaceTab) => rememberTabScrollRef.current(from, to), []);
  const handoffRef = useRef<(mode: WorkspaceMode, anchor?: HTMLElement | null) => void>(() => {});
  const handoff = useCallback((mode: WorkspaceMode, anchor?: HTMLElement | null) => handoffRef.current(mode, anchor), []);
  // Web `workspace_ready`: published AI knowledge and its source transcript, live as generation lands. Before that the
  // episode shows Web's unprocessed state, whose "AI 处理" runs transcription and AI content in one step.
  const workspaceReady = Boolean(
    !asr.access?.locked && ((knowledge.document && asr.state?.transcript) || (knowledge.document && asr.episode?.workspaceReady)),
  );
  // Until the local content snapshot arrives, availability is unknown, not unprocessed.
  // Provider configuration is deliberately excluded: opening a saved episode needs no API.
  const openingError = asr.metadataError || (!asr.state ? asr.stateError : '') || (!knowledge.state ? knowledge.error : '');
  const opening = !asr.episode || !asr.state || !knowledge.state;
  const layoutReady = opening && !openingError ? undefined : workspaceReady;
  const processing = useDeviceEpisodeProcessing(episodeID, asr, knowledge);
  usePublishWorkspaceAvailability(episodeID, layoutReady);
  const navigation = useDeviceWorkspaceNavigation({ episodeId: episodeID,
    activeTime: fallbackActiveTime, getActiveTime,
    workspaceReady: layoutReady, queueScrollHandoff: handoff, onBeforeTabChange: rememberTabScroll });
  const document = useTranscriptDocument(asr.state?.transcript ?? null);
  const [following, setFollowing] = useWorkspaceTranscriptSync();
  const overlays = useEpisodeWorkspaceOverlays();
  useDeviceReadState(episodeID, workspaceReady, asr.episode, asr.setEpisode, overlays.notifyError);
  const translationPorts = useDeviceTranslationPorts();
  const translation = useEpisodeTranslationState({ episodeId: episodeID, sentences: document.sentences ?? [], ports: translationPorts,
    text, notify: overlays.notify, notifyError: overlays.notifyError });
  const readMembership = listPicker.readMembership;
  const notifyListError = overlays.notifyError;
  useEffect(() => {
    const request = new AbortController();
    void readMembership(request.signal).catch(error => {
      if (!request.signal.aborted) notifyListError(error instanceof Error ? error.message : '列表归属读取失败。');
    });
    return () => request.abort();
  }, [readMembership, notifyListError]);
  const heroRef = useRef<HTMLElement>(null), titleRef = useRef<HTMLHeadingElement>(null), actionsRef = useRef<HTMLDivElement>(null);
  const stickyNavRef = useRef<HTMLDivElement>(null);
  const alive = useRef(false), pending = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const detail = useMemo(() => {
    if (!asr.episode) return null;
    const isQueued = queue.state.episodeIDs.includes(episodeID) || optimisticQueuedEpisodeID === episodeID;
    const value = episodeOpening(asr.episode, isQueued);
    const streamableUpload = Boolean(activeCloudScope()) && isCloudUploadStreamable(asr.episode);
    return { ...value, state: { ...value.state, list_name: listPicker.currentListName ?? null },
      quality: { ...value.quality, workspace_ready: workspaceReady,
        can_stream: value.quality.can_stream || streamableUpload,
        audio_source: value.quality.can_stream ? value.quality.audio_source : streamableUpload ? 'remote' as const : value.quality.audio_source } };
  }, [asr.episode, episodeID, queue.state.episodeIDs, optimisticQueuedEpisodeID, listPicker.currentListName, workspaceReady]);
  const context = useMemo(() => detail ? { kind: 'podcast' as const, label: detail.title,
    imageUrl: detail.episode.episode_image_url || detail.episode.podcast_image_url || undefined } : undefined, [detail]);
  const { getScrollTarget, queueScrollHandoff } = useWorkspaceScrollHandoff(navigation);
  useEffect(() => {
    handoffRef.current = queueScrollHandoff;
    return () => { handoffRef.current = () => {}; };
  }, [queueScrollHandoff]);
  const { rememberTabScroll: rememberWorkspaceTabScroll } = useWorkspaceTabScrollMemory({
    effectiveWorkspaceTab: navigation.effectiveWorkspaceTab, getScrollTarget, stickyNavRef,
    contentReady: navigation.effectiveWorkspaceTab !== 'transcript' || document.sentences !== null || Boolean(document.error),
  });
  useEffect(() => {
    rememberTabScrollRef.current = rememberWorkspaceTabScroll;
    return () => { rememberTabScrollRef.current = () => {}; };
  }, [rememberWorkspaceTabScroll]);
  const closeMenu = useCallback(() => overlays.closeMoreMenu(), [overlays.closeMoreMenu]);
  useDashboardScrollChrome({ context, enabled: Boolean(detail), getScrollTarget, goTopInclusive: true,
    goTopThreshold: 72, titleAnchorRef: titleRef, stickyAnchorRef: actionsRef,
    secondaryStickyAnchorRef: layoutReady ? stickyNavRef : undefined, onContextVisibilityChange: closeMenu });
  const notifyClipError = overlays.notifyError;
  useEffect(() => {
    const controller = new AbortController();
    nativeClips.episodeClips(episodeID, controller.signal).then(result => { if (!controller.signal.aborted) setClips(result); })
      .catch(error => { if (!controller.signal.aborted) notifyClipError(error instanceof Error ? error.message : '片段读取失败。'); });
    return () => controller.abort();
  }, [episodeID, notifyClipError, setClips]);
  const playing = current && ['playing', 'loading', 'buffering'].includes(playback.state.status);
  const notifyActionError = overlays.notifyError;
  const notifyMessage = overlays.notify;
  const playCheckedRef = useRef(playback.playChecked);
  playCheckedRef.current = playback.playChecked;
  const mediaPending = useRef(false);
  const runMedia = useCallback(async (operation: () => Promise<unknown>) => {
    if (mediaPending.current) return false;
    mediaPending.current = true;
    try { await operation(); return true; }
    catch (error) { if (alive.current) notifyActionError(error instanceof Error ? error.message : '操作未完成，请重试。'); return false; }
    finally { mediaPending.current = false; }
  }, [notifyActionError]);
  const run = useCallback(async (operation: () => Promise<unknown>) => {
    if (pending.current) return false;
    pending.current = true;
    try { await operation(); return true; }
    catch (error) { if (alive.current) notifyActionError(error instanceof Error ? error.message : '操作未完成，请重试。'); return false; }
    finally { pending.current = false; }
  }, [notifyActionError]);
  // Web workspace share over the Share Sheet; the device has no page URL to copy, so failure asks for a retry.
  const shareEpisode = useCallback(async () => {
    try { await shareDeviceEpisode(episodeID); notifyMessage('分享面板已打开。'); }
    catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      notifyActionError('无法打开分享面板，请重试。');
    }
  }, [episodeID, notifyActionError, notifyMessage]);
  const seek = useCallback((seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    setFallbackTime(seconds);
    void runMedia(() => playCheckedRef.current(episodeID, seconds));
  }, [episodeID, runMedia, setFallbackTime]);
  const clipCreation = useDeviceClipCreation(episodeID, overlays.notify, overlays.notifyError,
    useCallback((clip: DeviceClip) => setClips(items => [clip, ...items.filter(item => item.id !== clip.id)]), [setClips]),
    undefined, undefined, displayedSource?.timingStatus === 'word_timestamps' ? displayedSource.projectionID : undefined);
  const liveClock = useMemo<TranscriptLiveClockBinding>(() => ({
    clock: playback.clock,
    episodeID,
    isCurrent: current,
    fallbackTime: fallbackActiveTime,
  }), [playback.clock, episodeID, current, fallbackActiveTime]);
  const readerProps = { document, createClip: clipCreation.createClip, episodeTitle: asr.episode?.title ?? '', podcastTitle: asr.episode?.podcastTitle,
    podcastImageUrl: asr.episode?.podcastArtworkUrl, activeTime: fallbackActiveTime, liveClock,
    playing: current && playback.state.status === 'playing', onPlay: seek, onMessage: overlays.notify,
    following, onFollowingChange: setFollowing, locateTarget: navigation.transcriptLocateTarget,
    onLocateConsumed: navigation.consumeTranscriptLocate, translations: translation.sentenceTranslations,
    translationMode: translation.effectiveDisplayMode, translationLanguage: translation.activeLanguageCode };
  const transcriptLoading = Boolean(asr.state?.transcript && !document.sentences && !document.error);
  if (!detail || opening || (workspaceReady && transcriptLoading)) return <EpisodeWorkspaceFrame
    mode={openingError ? 'content' : navigation.activeWorkspaceMode} reversed={navigation.panesReversed}>
    <EpisodeWorkspaceLoading tabs={episodeWorkspaceTabs(text)} mode={navigation.activeWorkspaceMode}
      selectMode={navigation.selectWorkspaceMode} swap={navigation.togglePanesReversed}
      error={Boolean(openingError)} message={openingError} onRetry={() => { asr.refresh(); knowledge.refresh(); }} />
  </EpisodeWorkspaceFrame>;
  return <EpisodeWorkspaceFrame mode={navigation.activeWorkspaceMode} reversed={navigation.panesReversed} ready>
    <EpisodeActionNoticeSurface Link={ShellLink} notice={overlays.notice} onDismiss={overlays.dismissNotice} />
    <div className={playback.state.episodeID ? 'episode-workspace has-player' : 'episode-workspace'}>
      <LiveEpisodeWorkspaceHeader Link={ShellLink} episodeID={episodeID} clock={playback.clock} detail={detail} heroRef={heroRef} heroTitleRef={titleRef}
        completed={Boolean(detail.state.completed)} isYouTubeEpisode={detail.media.kind === 'youtube'} isCurrentEpisode={current}
        isInPlaybackQueue={Boolean(detail.state.queued)} playbackDuration={current ? playback.state.duration ?? 0 : asr.episode?.durationSeconds ?? 0}
        fallbackPosition={detail.state.play_position_seconds} />
      <div ref={actionsRef} className="episode-primary-actions">
        <EpisodeWorkspaceActions detail={detail} isCurrentEpisode={current} playing={playing} activeTranslationRun={translation.activeRun}
          {...overlays} onQueueEpisode={async position => {
            const tx = queueSequencer.current.begin();
            setOptimisticQueuedEpisodeID(episodeID);
            try {
              await queue.enqueue(position, episodeID);
              if (tx.signal.aborted) return;
              tx.markCommitted();
            } catch (error) {
              if (tx.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
              if (alive.current && tx.isLatest()) setOptimisticQueuedEpisodeID(null);
              if (alive.current) notifyActionError(error instanceof Error ? error.message : '无法更新播放队列，请重试。');
            } finally {
              tx.finish();
            }
          }}
          onTogglePlay={() => {
            const resumePos = current ? playback.getPosition() : playback.state.position;
            void runMedia(() => (playback.state.status === 'failed' || playback.state.status === 'idle')
              ? playback.playChecked(episodeID, resumePos > 0 ? resumePos : undefined)
              : playback.command(playing ? 'pause' : 'resume'));
          }}
          onPlay={() => { void runMedia(() => playback.playChecked(episodeID)); }}
          onUpdateState={async values => {
            const key = 'starred' in values ? 'starred' : 'is_read' in values ? 'is_read' : 'completed';
            const field = key === 'is_read' ? 'isRead' : key;
            const currentUserState = asr.episode?.userState;
            const nextValue = values[key];
            if (!currentUserState || typeof nextValue !== 'boolean') {
              notifyActionError('无法更新节目状态，请重新读取。');
              return false;
            }
            if (committedUserStateRef.current?.episodeID !== episodeID) {
              committedUserStateRef.current = { episodeID, userState: currentUserState };
            }
            const tx = stateSequencer.current.begin();
            const optimisticUserState: LibraryUserState = {
              ...currentUserState,
              [field]: nextValue,
              ...(field === 'completed' && nextValue ? { inInbox: false } : {}),
            };
            asr.setEpisode(previous => previous?.id === episodeID ? { ...previous, userState: optimisticUserState } : previous);
            try {
              const committedBase = committedUserStateRef.current.userState;
              const serverState = await deviceLibraryState.set({ ...currentUserState, revision: Math.max(currentUserState.revision, committedBase.revision) }, field, nextValue);
              if (tx.signal.aborted) return false;
              if (tx.shouldAdvanceCommitted()) {
                committedUserStateRef.current = { episodeID, userState: serverState };
                tx.markCommitted();
              }
              if (alive.current && tx.isLatest()) {
                asr.setEpisode(previous => previous?.id === episodeID ? { ...previous, userState: serverState } : previous);
              }
              return true;
            } catch (error) {
              if (tx.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return false;
              if (alive.current && tx.isLatest() && committedUserStateRef.current?.episodeID === episodeID) {
                const rollback = committedUserStateRef.current.userState;
                asr.setEpisode(previous => previous?.id === episodeID ? { ...previous, userState: rollback } : previous);
              }
              if (alive.current) notifyActionError(error instanceof Error ? error.message : '操作未完成，请重试。');
              return false;
            } finally {
              tx.finish();
            }
          }}
          onOpenListPicker={async trigger => { listTrigger.current = trigger; await run(listPicker.refresh); }} onOpenExport={overlays.openExport}
          onOpenTranslate={overlays.openTranslate} onShareEpisode={shareEpisode}
          onCloseMoreMenu={overlays.closeMoreMenu} onOpenMoreMenu={overlays.openMoreMenu} onMoveMoreMenuFocus={overlays.moveMoreMenuFocus} />
      </div>
      {overlays.exportPresence !== 'unmounted' ? <EpisodeExportDialogSurface key={overlays.exportDialogKey} port={deviceEpisodeExport}
        state={overlays.exportPresence} episodeId={episodeID} episodeTitle={detail.title} text={text} onClose={overlays.closeExport} /> : null}
      {overlays.translatePresence !== 'unmounted' ? <EpisodeTranslateDialog key={overlays.translateDialogKey} state={overlays.translatePresence}
        episodeTitle={detail.title} translations={translation.targets} sourceLanguageLabel={translation.sourceLanguageLabel}
        activeLanguageCode={translation.activeLanguageCode} displayMode={translation.displayMode} text={text} onClose={overlays.closeTranslate}
        onTranslate={languageCode => void translation.translate(languageCode)} onUse={translation.useTranslation}
        onToggleHidden={translation.hideTranslation} onToggleTranslationOnly={translation.toggleTranslationOnly} /> : null}
      <EpisodeAddToListDialog open={listPicker.open} episode={{ title: detail.title, imageUrl: detail.episode.episode_image_url || detail.episode.podcast_image_url }}
        lists={listPicker.lists} currentListName={listPicker.currentListName} busy={listPicker.busy} text={text}
        onClose={() => { listPicker.close(); window.requestAnimationFrame(() => listTrigger.current?.focus()); }}
        onRefresh={listPicker.refresh} onAssign={async list => { await listPicker.assign(list); window.requestAnimationFrame(() => listTrigger.current?.focus()); }} onCreate={listPicker.create} />
      {asr.episode && (layoutReady ? <DeviceEpisodeContent episode={asr.episode}
        navigation={navigation} stickyNavRef={stickyNavRef} seek={seek}
        knowledge={['summary', 'keywords', 'mindmap', 'highlights'].includes(navigation.effectiveWorkspaceTab) && <DeviceKnowledgeContent
          tab={navigation.effectiveWorkspaceTab === 'mindmap' || navigation.effectiveWorkspaceTab === 'highlights' || navigation.effectiveWorkspaceTab === 'keywords' ? navigation.effectiveWorkspaceTab : 'summary'}
          episodeTitle={asr.episode.title} podcastTitle={asr.episode.podcastTitle ?? ''} podcastImageUrl={asr.episode.podcastArtworkUrl} onNotice={overlays.notify} document={knowledge.document}
          savedHighlights={asr.savedHighlights}
          onDeleteHighlight={async highlightID => {
            const previousHighlights = asr.savedHighlights;
            asr.setSavedHighlights(items => items.filter(item => item.id !== highlightID));
            try {
              await deleteCloudHighlight(highlightID, episodeID);
              overlays.notify(text('已删除高亮', 'Highlight deleted'));
            } catch (error) {
              if (alive.current) asr.setSavedHighlights(previousHighlights);
              throw error;
            }
          }}
          error={knowledge.error} retry={knowledge.refresh} sentences={document.sentences ?? []}
          translation={translation.activeTranslation} translationMode={translation.effectiveDisplayMode}
          seek={seconds => { if (seconds != null) seek(seconds); }} locate={(seconds, anchor) => {
            if (!knowledge.document?.sourceAvailable || !asr.state?.transcript) { overlays.notify('源逐字稿不可用，无法定位。'); return; }
            if (seconds != null) {
              navigation.requestTranscriptLocate(seconds);
              if (window.matchMedia(WORKSPACE_DESKTOP_MEDIA_QUERY).matches) navigation.selectWorkspaceMode('transcript', anchor);
              else navigation.selectWorkspaceTab('transcript');
            }
          }} />}
        clips={navigation.effectiveWorkspaceTab === 'clips' && <DeviceEpisodeClips clips={clips} onClipsChange={setClips} notify={overlays.notify}
          episode={{ id: episodeID, title: detail.title, podcastTitle: detail.episode.podcast_title,
            imageUrl: detail.episode.episode_image_url || detail.episode.podcast_image_url, publishedAt: detail.episode.published_at ?? '' }} />}
        reader={navigation.effectiveWorkspaceTab === 'transcript' ? <NativeTranscriptReader key={document.key} {...readerProps} /> : null} />
        : <DeviceEpisodeUnprocessed
          episode={asr.episode}
          transcriptReady={Boolean(asr.state?.transcript)}
          processing={processing}
          seek={seek}
          unlock={asr.access?.locked ? {
            cost: asr.access.unlock_cost,
            unlocking,
            onUnlock: () => {
              if (unlockPending.current) return;
              unlockPending.current = true;
              setUnlocking(true);
              void (async () => {
                try {
                  await unlockCloudEpisode(episodeID);
                  evictEpisodeRamCaches(activeCloudScope() ?? 'local', episodeID);
                  const unlockedDetail = await fetchCloudEpisodeDetail(episodeID);
                  recordUnlockedEpisodeDetail(episodeID, unlockedDetail);
                  patchCachedPodcastEpisodeReady(Number(unlockedDetail.episode?.podcast_id ?? 0), episodeID);
                  if (!alive.current) return;
                  asr.refresh({ keepDetailCache: true });
                  knowledge.refresh({ keepDetailCache: true });
                } catch (reason) {
                  if (alive.current) {
                    overlays.notifyError(reason instanceof Error ? reason.message : text('解锁失败，请重试。', 'Failed to unlock episode.'));
                  }
                } finally {
                  unlockPending.current = false;
                  if (alive.current) setUnlocking(false);
                }
              })();
            },
          } : undefined}
        />)}
      <EpisodeRelatedSection items={(asr.episode?.related ?? []).map(item => ({ id: item.id, title: item.title,
        podcast_title: item.podcastTitle, episode_image_url: item.artworkUrl, podcast_image_url: item.podcastArtworkUrl,
        published_at: item.publishedAt ?? '', duration_seconds: item.durationSeconds }))} />
    </div>
    {navigation.activeWorkspaceMode === 'transcript' && <WorkspaceTranscriptPanelSurface
      close={navigation.closeSplitWorkspace} swap={navigation.togglePanesReversed}>
      <NativeTranscriptReader key={document.key} {...readerProps} variant="panel" />
    </WorkspaceTranscriptPanelSurface>}
    {navigation.activeWorkspaceMode === 'player' && asr.episode && <DeviceEpisodePlayerPanel episode={asr.episode} activeTime={fallbackActiveTime}
      swap={navigation.togglePanesReversed} openTranscript={seconds => {
        navigation.selectWorkspaceMode('transcript'); navigation.requestTranscriptLocate(seconds);
      }} />}
    {asr.state?.transcript && <DeviceEpisodeChat key={episodeID} episodeID={episodeID} title={detail.title}
      onLocate={seconds => {
        navigation.requestTranscriptLocate(seconds);
        if (window.matchMedia(WORKSPACE_DESKTOP_MEDIA_QUERY).matches) navigation.selectWorkspaceMode('transcript');
        else navigation.selectWorkspaceTab('transcript');
      }} />}
  </EpisodeWorkspaceFrame>;
}
