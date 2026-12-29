"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ShellLink } from "../../components/ShellPlatform";
import { AppIcon } from "../../components/AppIcon";
import { useLanguage } from "../../components/LanguageProvider";
import { useDashboardScrollChrome, getDashboardScrollTarget } from "../../components/DashboardScrollChrome";
import { LibraryConfirmationDialog } from "../../components/LibraryConfirmationDialog";
import { PodcastMindmap } from "../../components/PodcastMindmap";
import { EpisodeWorkspaceFrame } from "../../app/dashboard/episodes/[id]/episode-workspace-frame";
import { EpisodeWorkspaceHeaderSurface } from "../../app/dashboard/episodes/[id]/episode-workspace-header-surface";
import { EpisodeWorkspaceNavigation } from "../../app/dashboard/episodes/[id]/episode-workspace-navigation";
import { EpisodeWorkspaceLoading } from "../../app/dashboard/episodes/[id]/episode-workspace-loading";
import { EpisodeActionNoticeSurface } from "../../app/dashboard/episodes/[id]/episode-action-notice-surface";
import { useEpisodeWorkspaceOverlays } from "../../app/dashboard/episodes/[id]/use-episode-workspace-overlays";
import { AIKnowledgeSummary } from "../../app/dashboard/episodes/[id]/episode-summary";
import { EpisodeKeywords } from "../../app/dashboard/episodes/[id]/episode-keywords";
import { EpisodeHighlights } from "../../app/dashboard/episodes/[id]/episode-highlights";
import { EpisodeShownotes } from "../../app/dashboard/episodes/[id]/episode-shownotes";
import { TranscriptReader, type TranscriptReaderProps } from "../../app/dashboard/episodes/[id]/transcript-reader";
import { EpisodeTranslateDialog } from "../../app/dashboard/episodes/[id]/episode-translate-dialog";
import { episodeWorkspaceTabs } from "../../app/dashboard/episodes/[id]/episode-workspace-tabs";
import { projectedMindmap } from "../../app/dashboard/episodes/[id]/episode-translation";
import type { EpisodeTranslationDisplayMode, WorkspaceTab } from "../../app/dashboard/episodes/[id]/episode-types";
import type { TranscriptLocateTarget } from "../../app/dashboard/episodes/[id]/transcript/transcript-types";
import type { OfflineEpisode, OfflinePort } from "./offline-contract";
import type { PlayerClockStore } from "../player/player-clock-store";
import menuStyles from "../../app/dashboard/episodes/[id]/episode-action-menu.module.css";
import styles from "./offline.module.css";

type OfflineClock = Pick<PlayerClockStore, "getTime" | "subscribe">;

function OfflineTranscript({ clock, ...props }: Omit<TranscriptReaderProps, "activeTime"> & { clock: OfflineClock }) {
  const activeTime = useSyncExternalStore(clock.subscribe, clock.getTime, () => 0);
  return <TranscriptReader {...props} activeTime={activeTime} />;
}

export function OfflineEpisodeScreen({ id, port, clock, playing, play, pause, onDeleted }: {
  id: number; port: OfflinePort; clock: OfflineClock; playing: boolean;
  play: (copy: OfflineEpisode, seconds: number) => Promise<void>; pause: () => void; onDeleted: () => void;
}) {
  const { text } = useLanguage();
  const [copy, setCopy] = useState<OfflineEpisode | null>(null), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0), [tab, setTab] = useState<WorkspaceTab>("summary");
  const [deleting, setDeleting] = useState(false), [following, setFollowing] = useState(false);
  const [language, setLanguage] = useState<string | null>(null);
  const [mode, setMode] = useState<EpisodeTranslationDisplayMode>("bilingual");
  const [locateTarget, setLocateTarget] = useState<TranscriptLocateTarget | null>(null);
  const hero = useRef<HTMLElement>(null), title = useRef<HTMLHeadingElement>(null), actions = useRef<HTMLDivElement>(null), sticky = useRef<HTMLDivElement>(null);
  const { closeMoreMenu, closeTranslate, dismissNotice, moreMenuRef, moreMounted, moreOpen, morePresence, moreTriggerRef, notice, notify, notifyError, openMoreMenu, openTranslate, translatePresence, translateTriggerRef, moveMoreMenuFocus } = useEpisodeWorkspaceOverlays();
  useEffect(() => {
    const request = new AbortController();
    void port.read(id, request.signal).then(value => {
      if (request.signal.aborted) return;
      if (!value) throw new Error("本集没有已保存的离线内容。");
      setCopy(value); setError("");
      setTab(value.text?.knowledge ? "summary" : value.text?.sentences.length ? "transcript" : "shownotes");
    }).catch(reason => { if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => request.abort();
  }, [id, port, attempt]);
  const context = useMemo(() => copy ? { kind: "podcast" as const, label: copy.episode.title } : undefined, [copy]);
  useDashboardScrollChrome({ context, enabled: Boolean(copy), getScrollTarget: getDashboardScrollTarget,
    titleAnchorRef: title, stickyAnchorRef: actions, secondaryStickyAnchorRef: sticky, goTopThreshold: 72, goTopInclusive: true });
  const tabs = episodeWorkspaceTabs(text).filter(([key]) => key !== "clips");
  const translation = copy?.translations.find(run => run.language_code === language)?.output ?? null;
  const translationMode = translation ? mode : "hidden";
  const translations = useMemo(() => new Map(translation?.transcript.map(item => [item.sentence_id, item.text]) ?? []), [translation]);
  const seek = (seconds?: number | null) => {
    if (!copy?.audio) { notify(text("本集未下载音频。", "Audio has not been downloaded.")); return; }
    void play(copy, seconds ?? 0).catch(reason => notifyError(reason instanceof Error ? reason.message : String(reason)));
  };
  const locate = (seconds?: number | null) => { if (seconds != null) { setTab("transcript"); setLocateTarget({ requestId: Date.now(), seconds }); } };
  if (!copy) return <EpisodeWorkspaceFrame mode="content" reversed={false}><EpisodeWorkspaceLoading mode="content" tabs={tabs}
    selectMode={() => undefined} swap={() => undefined} error={Boolean(error)} message={error} onRetry={() => setAttempt(value => value + 1)} /></EpisodeWorkspaceFrame>;
  const episode = copy.episode, content = copy.text, knowledge = content?.knowledge;
  return <EpisodeWorkspaceFrame mode="content" reversed={false} ready>
    <EpisodeActionNoticeSurface Link={ShellLink} notice={notice} onDismiss={dismissNotice} />
    <div className="episode-workspace">
      <EpisodeWorkspaceHeaderSurface Link={ShellLink} detail={{ episode, title: episode.title, navigation: {} }} heroRef={hero} heroTitleRef={title}
        offline completed={false} isYouTubeEpisode={false} isCurrentEpisode={false} isInPlaybackQueue={false}
        playbackDuration={episode.duration_seconds ?? 0} />
      <div ref={actions} className={`episode-primary-actions ${styles.offlineActions}`}><div className="episode-actions">
        <div className="episode-action-group"><button className="play-button" disabled={!copy.audio} onClick={() => playing ? pause() : seek(clock.getTime())}><AppIcon name={playing ? "pause" : "circle-play"} size={16} />{playing ? text("暂停", "Pause") : text("播放", "Play")}</button>
          <div className="action-popover-wrap"><button ref={moreTriggerRef} className="more-button" aria-label={text("更多操作", "More actions")} aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => moreOpen ? closeMoreMenu(true) : openMoreMenu()}><AppIcon name="ellipsis" size={16} /></button>
            {moreMounted ? <div ref={moreMenuRef} className={`action-menu ${menuStyles.menu} ${styles.offlineMenu}`} role="menu" tabIndex={-1} aria-hidden={!moreOpen} inert={!moreOpen} data-state={morePresence === "open" ? "open" : "closed"} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); closeMoreMenu(true); } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) { event.preventDefault(); moveMoreMenuFocus(event.key === "ArrowDown" ? "next" : event.key === "ArrowUp" ? "previous" : event.key === "Home" ? "first" : "last"); } }}>
              <ShellLink role="menuitem" href={`/dashboard/episodes/${id}`} onClick={() => closeMoreMenu()}><AppIcon name="globe" size={16} />{text("在线节目", "Online Episode")}</ShellLink>
              <div className="action-menu-separator" role="separator" />
              <button role="menuitem" onClick={() => { closeMoreMenu(); setDeleting(true); }}><AppIcon name="trash" size={16} />{text("删除", "Delete")}</button>
            </div> : null}
          </div>
        </div>
        <span className={styles.offlineMode}><AppIcon name="cloud-off" size={16} />{text("离线模式", "Offline Mode")}</span>
        {copy.translations.length ? <div className="episode-action-group episode-actions-right"><button ref={translateTriggerRef} onClick={openTranslate} aria-label={text("翻译", "Translate")}><AppIcon name="languages" size={16} /></button></div> : null}
      </div></div>
      <div className={styles.offlineInfo}><AppIcon name="info" size={16} /><p>{text("离线模式使用已保存的内容和逐字稿时间戳。如音频中的广告发生变化，逐字稿与播放位置可能存在偏差。", "Offline mode uses saved content and transcript timestamps. Changes to ads in the audio may cause transcript timing to differ.")}</p></div>
      <EpisodeWorkspaceNavigation stickyNavRef={sticky} singleColumnOnly visibleTabs={tabs} effectiveWorkspaceTab={tab}
        activeWorkspaceMode="content" selectWorkspaceMode={() => undefined} selectWorkspaceTab={setTab} />
      <section className={`workspace-content workspace-content-${tab}`}>
        {tab === "summary" && knowledge ? <AIKnowledgeSummary artifact={knowledge} sentences={content?.sentences ?? []} seek={seek} locate={locate} translation={translation} translationMode={translationMode} /> : null}
        {tab === "mindmap" && knowledge?.output.mindmap ? <PodcastMindmap mindmap={projectedMindmap(knowledge.output.mindmap, translation?.mindmap, translationMode)} episodeTitle={episode.title} translationMode={translationMode} locate={locate} /> : null}
        {tab === "keywords" && knowledge ? <EpisodeKeywords aiKeywords={knowledge.output.keywords} fallbackKeywords={[]} segments={[]} translatedKeywords={translation?.keywords} translationMode={translationMode} /> : null}
        {tab === "highlights" && knowledge ? <EpisodeHighlights episodeTitle={episode.title} podcastTitle={episode.podcast_title} podcastImageUrl={episode.podcast_image_url} aiHighlights={knowledge.output.highlights} savedHighlights={[]} sentences={content?.sentences ?? []} seek={seek} locate={locate} onNotice={message => notify(message)} onDelete={async () => { throw new Error("离线副本为只读。"); }} translatedHighlights={translation?.highlights} translationMode={translationMode} /> : null}
        {tab === "transcript" && content?.sentences.length ? <OfflineTranscript sentences={content.sentences} clock={clock} playing={playing}
          episodeTitle={episode.title} podcastTitle={episode.podcast_title} podcastImageUrl={episode.podcast_image_url} seek={seek}
          translations={translations} translationMode={translationMode} followPlayback={following} onFollowPlaybackChange={setFollowing}
          locateTarget={locateTarget} onLocateConsumed={() => setLocateTarget(null)} onMessage={notify}
          createClip={async () => { notify(text("请从完整节目页面创建片段。", "Open the online episode to create clips.")); }} /> : null}
        {tab === "shownotes" ? <EpisodeShownotes title={episode.title} description={episode.description} descriptionHtml={episode.description_html} duration={episode.duration_seconds} seek={seek} text={text} /> : null}
        {(tab === "transcript" && !content?.sentences.length) || (["summary", "mindmap", "keywords", "highlights"].includes(tab) && !knowledge)
          ? <p>{text("本集尚未保存这部分内容。", "This content has not been saved.")}</p> : null}
      </section>
    </div>
    {translatePresence !== "unmounted" ? <EpisodeTranslateDialog savedOnly state={translatePresence} episodeTitle={episode.title}
      translations={copy.translations} sourceLanguageLabel={{ zh: "原文", en: "Original" }} activeLanguageCode={language} displayMode={mode}
      text={text} onClose={closeTranslate} onTranslate={() => undefined} onUse={setLanguage}
      onToggleHidden={() => setMode(value => value === "hidden" ? "bilingual" : "hidden")}
      onToggleTranslationOnly={() => setMode(value => value === "translation_only" ? "bilingual" : "translation_only")} /> : null}
    {deleting ? <LibraryConfirmationDialog appearance="download" title={text("删除节目", "Delete Episode")}
      description={port.localText ? text("删除下载音频，文本和翻译仍保留。", "Remove downloaded audio. Text and translations are kept.") : text("删除此设备的离线副本，原始内容仍保留。", "Remove this offline copy. Original content is kept.")}
      confirmLabel={text("删除", "Delete")} pendingLabel={text("正在删除…", "Deleting…")} onClose={() => setDeleting(false)}
      onConfirm={async signal => { await port.remove(id, signal); onDeleted(); }} /> : null}
  </EpisodeWorkspaceFrame>;
}
