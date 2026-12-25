"use client";

import { Fragment, useMemo, useRef, useState } from "react";
import { useWorkspaceDesktop } from "../../../../features/workspace/use-workspace-layout-preference";
import { createPortal } from "react-dom";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import {
  groupTranscriptBlocks,
  groupTranscriptTurns,
  transcriptDisplayText,
  type TranscriptDisplayLanguage,
} from "../../../../lib/transcript-blocks";
import { TranscriptHighlightDialog, type TranscriptHighlightActions } from "./transcript-highlight-dialog";
import type { EpisodeTranslationDisplayMode } from "./episode-types";
import { findActiveTranscriptSentence } from "./transcript/transcript-dom";
import { useTranscriptLocator } from "./transcript/use-transcript-locator";
import { useTranscriptFollow } from "./transcript/use-transcript-follow";
import { shouldShowTranscriptFollowLocator } from "./transcript/transcript-follow-state";
import { useTranscriptSearch } from "./transcript/use-transcript-search";
import { useTranscriptSelection } from "./transcript/use-transcript-selection";
import selectionStyles from "./transcript/selection-toolbar.module.css";
import { useTranscriptTools } from "./transcript/use-transcript-tools";
import type { TranscriptLocateTarget, TranscriptSentence } from "./transcript/transcript-types";
import { transcriptSpeakerLabel, transcriptSpeakerTone, type SpeakerNames } from "./transcript/transcript-speakers";
import { TranscriptTurnHeader } from "./transcript/TranscriptTurnHeader";
import { TranscriptTimeDialog } from "./transcript/transcript-time-dialog";
import { useTranscriptOffset } from "./transcript/use-transcript-offset";
import { TranscriptText } from "./transcript/TranscriptText";

export type { TranscriptSentence } from "./transcript/transcript-types";

export type TranscriptReaderProps = {
  sentences: TranscriptSentence[];
  activeTime: number;
  playing: boolean;
  episodeTitle: string;
  podcastTitle?: string;
  podcastImageUrl?: string | null;
  seek: (value?: number | null) => void;
  createClip: (sentence: TranscriptSentence, contextual?: boolean) => Promise<void>;
  onMessage: (value: string) => void;
  variant?: "page" | "panel";
  locateTarget?: TranscriptLocateTarget | null;
  onLocateConsumed: (requestId: number) => void;
  followPlayback: boolean;
  onFollowPlaybackChange: (following: boolean) => void;
  translations?: Map<string, string>;
  translationMode?: EpisodeTranslationDisplayMode;
  displayLanguage?: TranscriptDisplayLanguage;
  speakerNames?: SpeakerNames;
  highlightActions?: TranscriptHighlightActions;
};

export function TranscriptReader({
  sentences,
  activeTime,
  playing,
  episodeTitle,
  podcastTitle,
  podcastImageUrl,
  seek,
  createClip,
  onMessage,
  variant = "page",
  locateTarget = null,
  onLocateConsumed,
  followPlayback,
  onFollowPlaybackChange,
  translations = new Map(),
  translationMode = "hidden",
  displayLanguage = "unknown",
  speakerNames = {},
  highlightActions,
}: TranscriptReaderProps) {
  const { text } = useLanguage();
  const rootRef = useRef<HTMLElement>(null);
  const desktop = useWorkspaceDesktop();
  const { offset, setOffset } = useTranscriptOffset();
  const [offsetOpen, setOffsetOpen] = useState(false);
  const turns = useMemo(() => groupTranscriptTurns(sentences), [sentences]);
  const {
    actionNotice,
    closeSentenceActions,
    closeSharedSentence,
    clipBusy,
    copySentence,
    createSentenceClip,
    openSentenceShare,
    readingStageRef,
    selectTranscriptText,
    startTranscriptSelection,
    selection,
    sharedSentence,
    showActionNotice,
  } = useTranscriptSelection({
    createClip,
    formatText: transcriptDisplayText,
    rootRef,
    sentences,
    text,
  });
  const displayTextForSentence = useMemo(
    () => translationMode === "translation_only" && translations.size
      ? (sentence: TranscriptSentence) => translations.get(String(sentence.id)) || sentence.text
      : undefined,
    [translationMode, translations],
  );
  const blocks = useMemo(
    () => groupTranscriptBlocks(sentences, { language: displayLanguage, textForSentence: displayTextForSentence, compact: !desktop }),
    [desktop, displayLanguage, displayTextForSentence, sentences],
  );
  const {
    clearSearch,
    closeSearch,
    closeSearchAndRestoreFocus,
    normalizedSearch,
    searchInputRef,
    searchOpen,
    searchPanelRef,
    searchQuery,
    searchResults,
    searchTriggerRef,
    setSearchQuery,
    submitSearch,
    toggleSearch,
  } = useTranscriptSearch({ turns: blocks });
  const transcriptDuration = sentences.at(-1)?.end_seconds || 0;
  const activeSentence = findActiveTranscriptSentence(sentences, activeTime < 0 ? activeTime : activeTime - offset);
  const hasTranscriptTools = variant === "page" || variant === "panel";

  const {
    beginProgrammaticScroll,
    disableFollowing,
    followNotice,
    restorePlaybackFocus: restoreTranscriptPlaybackFocus,
    resumeFollowing,
  } = useTranscriptFollow({
    activeSentence,
    followPlayback,
    hasTranscriptTools,
    onFollowPlaybackChange,
    playing,
    rootRef,
    translationMode,
    translations,
    variant,
  });
  const showFollowLocator = shouldShowTranscriptFollowLocator(Boolean(activeSentence), followPlayback);
  const { locatedSentenceId, locateSentence } = useTranscriptLocator({
    beginProgrammaticScroll,
    locateTarget,
    onExternalLocate: disableFollowing,
    onLocateConsumed,
    rootRef,
    sentences,
  });

  const {
    closeJump,
    closeTools,
    copyTranscript,
    jumpOpen,
    jumpSeconds,
    jumpToTranscriptTime,
    locateTranscriptSentence,
    moreMenuRef,
    moreOpen,
    moreTriggerRef,
    navigateMoreMenu,
    openJump,
    restorePlaybackFocus,
    toggleMore,
  } = useTranscriptTools({
    activeSentence,
    activeTime,
    timeOffset: offset,
    closeSearch,
    disableFollowing,
    formatText: transcriptDisplayText,
    locateSentence,
    onMessage,
    resumeFollowing,
    restorePlaybackFocus: restoreTranscriptPlaybackFocus,
    seek,
    sentences,
    text,
    transcriptDuration,
    turns,
  });

  function highlightSearchText(value: string) {
    if (!normalizedSearch) return value;
    const escapedSearch = normalizedSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return value.split(new RegExp(`(${escapedSearch})`, "gi")).map((part, index) => part.toLocaleLowerCase() === normalizedSearch
      ? <mark key={`${part}-${index}`}>{part}</mark>
      : part);
  }

  const transcriptTools = hasTranscriptTools && sentences.length ? (
    <div className="transcript-tool-rail" aria-label={text("逐字稿工具", "Transcript tools")}>
      <button ref={searchTriggerRef} className={`ui-glass-control transcript-tool-button${searchOpen ? " active" : ""}`} data-ui-surface="glass" aria-expanded={searchOpen} aria-label={text("搜索逐字稿", "Search transcript")} title={text("搜索逐字稿", "Search transcript")} onClick={() => { toggleSearch(); closeTools(); }}>
        <AppIcon name="text-search" size={16} />
      </button>
      <button ref={moreTriggerRef} className={`ui-glass-control transcript-tool-button${moreOpen ? " active" : ""}`} data-ui-surface="glass" aria-expanded={moreOpen} aria-haspopup="menu" aria-label={text("更多逐字稿操作", "More transcript actions")} title={text("更多操作", "More actions")} onClick={toggleMore}>
        <AppIcon name="ellipsis" size={18} />
      </button>
      {showFollowLocator ? <button className="ui-glass-control transcript-follow-locator" data-ui-surface="glass" aria-label={text("回到当前播放位置并同步音频", "Return to the current playback position and sync with audio")} title={text("同步音频", "Sync with audio")} onClick={restorePlaybackFocus}><AppIcon name="chevrons-left-right-ellipsis" size={16} /></button> : null}
      {moreOpen ? <div ref={moreMenuRef} className="transcript-more-menu" role="menu" tabIndex={-1} aria-label={text("更多逐字稿操作", "More transcript actions")} onKeyDown={navigateMoreMenu}>
        <button role="menuitem" onClick={() => void copyTranscript()}><AppIcon name="copy" size={16} />{text("复制完整逐字稿", "Copy transcript")}</button>
        <button role="menuitem" onClick={openJump}><AppIcon name="clock" size={16} />{text("跳转到时间", "Jump to time")}</button>
        <div className="transcript-menu-separator" role="separator" />
        <button role="menuitem" onClick={() => { closeTools(); setOffsetOpen(true); }}><AppIcon name="timer-reset" size={16} />{text("调整时间偏移", "Adjust offset")}</button>
        <div className="transcript-menu-separator" role="separator" />
        <button role="menuitem" disabled={!selection && !activeSentence} onClick={() => { const target = selection?.sentence ?? activeSentence; if (target) openSentenceShare(target); closeTools(); }}><AppIcon name="share" size={16} />{text("分享高亮", "Share highlight")}</button>
      </div> : null}
    </div>
  ) : null;

  // Delegate native text-selection gestures without turning the document into a button.
  // The resulting action toolbar contains normal keyboard-accessible buttons.
  // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
  return <section ref={rootRef} onPointerDown={startTranscriptSelection} onPointerUp={selectTranscriptText} onClick={selectTranscriptText} className={`sentence-transcript transcript-variant-${variant}`} aria-label={text("逐句逐字稿", "Sentence-by-sentence transcript")}>
    {actionNotice ? <div className={`transcript-action-toast is-${actionNotice.kind}`} role={actionNotice.kind === "error" ? "alert" : "status"}><AppIcon name={actionNotice.kind === "error" ? "info" : "check"} size={20} fill="currentColor" />{actionNotice.message}</div> : null}
    {hasTranscriptTools && followNotice ? <div className="transcript-follow-toast" role="status"><AppIcon name="eye" size={15} />{text("与音频同步：开", "Sync with audio: ON")}</div> : null}
    {hasTranscriptTools && searchOpen && typeof document !== "undefined" ? createPortal(<section ref={searchPanelRef} className="transcript-search-panel" role="dialog" tabIndex={-1} aria-label={text("搜索逐字稿", "Search transcript")}>
      <header><h2>{text("搜索逐字稿", "Search transcript")}</h2><button type="button" aria-label={text("关闭搜索", "Close search")} onClick={closeSearchAndRestoreFocus}><AppIcon name="x" size={16} /></button></header>
      <form onSubmit={submitSearch}>
        <input ref={searchInputRef} value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder={text("搜索", "Search")} aria-label={text("搜索内容", "Search text")} />
        {searchQuery ? <button className="transcript-search-clear" type="button" aria-label={text("清空搜索", "Clear search")} onClick={clearSearch}><AppIcon name="x" size={16} /></button> : null}
        <button className="transcript-search-submit" type="submit" aria-label={text("开始搜索", "Run search")}><AppIcon name="search" size={16} /></button>
      </form>
      <div className="transcript-search-results">
        {!normalizedSearch ? <p>{text("无结果", "No results")}</p> : searchResults.length ? <>
          <p className="transcript-search-count">{text(`显示 ${searchResults.length} 条结果`, `Showing ${searchResults.length} results`)}</p>
          <div id="transcript-search-results" className="transcript-search-list">
            {searchResults.map((turn) => {
              const sentence = turn.sentences.find((item) => item.text.toLocaleLowerCase().includes(normalizedSearch)) || turn.sentences[0];
              return <button type="button" key={turn.key} onClick={() => locateTranscriptSentence(sentence, normalizedSearch)}>
                <span className="transcript-search-result-copy">
                  <span className="transcript-search-result-label">{transcriptSpeakerLabel(turn.speaker, speakerNames)}</span>
                  <span className="transcript-search-result-text">{highlightSearchText(transcriptDisplayText(turn.sentences.map((item) => item.text).join(" ")))}</span>
                </span>
                <AppIcon name="arrow-right" size={16} />
              </button>;
            })}
          </div>
        </> : <p>{text("无结果", "No results")}</p>}
      </div>
    </section>, document.body) : null}
    {hasTranscriptTools && jumpOpen ? <TranscriptTimeDialog mode="jump" value={jumpSeconds} maximum={transcriptDuration} onClose={closeJump} onApply={jumpToTranscriptTime} returnFocusRef={moreTriggerRef} /> : null}
    {offsetOpen ? <TranscriptTimeDialog mode="offset" value={offset} onClose={() => setOffsetOpen(false)} onApply={value => {
      try { setOffset(value); setOffsetOpen(false); }
      catch { onMessage(text("无法保存时间偏移，请重试。", "Could not save time offset. Please retry.")); }
    }} returnFocusRef={moreTriggerRef} /> : null}
    <div ref={readingStageRef} className="transcript-reading-stage">
      <div className="transcript-sentence-list">
        {blocks.map((block) => {
          const isActive = block.sentences.some((sentence) => activeSentence?.id === sentence.id);
          const isLocated = block.sentences.some((sentence) => locatedSentenceId === sentence.id);
          const translatedSentences = block.sentences.map((sentence) => ({
            sentence,
            text: translations.get(String(sentence.id)) || "",
          })).filter((item) => item.text);
          const showSource = translationMode !== "translation_only" || !translatedSentences.length;
          const showTranslation = translationMode !== "hidden" && translatedSentences.length > 0;
          const speakerLabel = transcriptSpeakerLabel(block.speaker, speakerNames);
          const speakerTone = transcriptSpeakerTone(speakerLabel);
          return <article className={`transcript-turn transcript-visual-block speaker-tone-${speakerTone}${block.startsSpeakerTurn ? " starts-speaker-turn" : ""}${isActive ? " active" : ""}${isLocated ? " located" : ""}`} aria-current={isActive ? "true" : undefined} data-transcript-block={block.key} data-located-sentence-id={isLocated ? locatedSentenceId : undefined} key={block.key}>
            <TranscriptTurnHeader startsSpeakerTurn={block.startsSpeakerTurn} speaker={block.speaker}
              speakerLabel={speakerLabel} startSeconds={block.start_seconds} onPlay={() => seek(Math.max(0, block.start_seconds + offset))} />
            {showSource ? <p className="transcript-turn-copy">{block.sentences.map((sentence, blockSentenceIndex) => {
              const sentenceIndex = sentences.findIndex((item) => item.id === sentence.id);
              const selectionStart = selection ? sentences.findIndex((item) => item.id === selection.startId) : -1;
              const selectionEnd = selection ? sentences.findIndex((item) => item.id === selection.endId) : -1;
              const isSelected = selection?.layer === "source" && selectionStart >= 0 && sentenceIndex >= Math.min(selectionStart, selectionEnd) && sentenceIndex <= Math.max(selectionStart, selectionEnd);
              const sentenceIsActive = !isSelected && activeSentence?.id === sentence.id;
              return <Fragment key={sentence.id}><span
                  id={`transcript-sentence-${sentence.id}`}
                  data-transcript-id={sentence.id}
                  className={`${sentence.kind === "heading" ? "is-heading " : ""}${sentenceIsActive ? "active " : ""}${isSelected ? "selected" : ""}`.trim()}
                ><TranscriptText value={sentence.text} language={displayLanguage} compact={!desktop} /></span>{blockSentenceIndex < block.sentences.length - 1 ? " " : null}</Fragment>;
            })}</p> : null}
            {showTranslation ? <p className={`transcript-turn-translation${!showSource ? " is-translation-only" : ""}`}>{translatedSentences.map(({ sentence, text: translatedText }, translatedIndex) => {
              const sentenceIndex = sentences.findIndex((item) => item.id === sentence.id);
              const selectionStart = selection ? sentences.findIndex((item) => item.id === selection.startId) : -1;
              const selectionEnd = selection ? sentences.findIndex((item) => item.id === selection.endId) : -1;
              const isSelected = selection?.layer === "translation" && selectionStart >= 0 && sentenceIndex >= Math.min(selectionStart, selectionEnd) && sentenceIndex <= Math.max(selectionStart, selectionEnd);
              const sentenceIsActive = !isSelected && activeSentence?.id === sentence.id;
              return <Fragment key={`translation-${sentence.id}`}><span
                id={!showSource ? `transcript-sentence-${sentence.id}` : undefined}
                data-transcript-translation-id={sentence.id}
                className={`${sentenceIsActive ? "active " : ""}${isSelected ? "selected" : ""}`.trim()}
              ><TranscriptText value={translatedText} compact={!desktop} /></span>{translatedIndex < translatedSentences.length - 1 ? " " : null}</Fragment>;
            })}</p> : null}
          </article>;
        })}
      </div>
      {transcriptTools}
      {selection ? <div className={`transcript-sentence-actions ${selectionStyles.toolbar}`} style={{ left: selection.left, top: selection.top }} role="toolbar" aria-label={text("这句话的操作", "Sentence actions")}>
        <button onClick={() => { const startSeconds = selection.sentence.start_seconds; closeSentenceActions(); seek(Math.max(0, startSeconds + offset)); }}><AppIcon name="play" size={16} />{text("播放", "Play")}</button>
        <button onClick={() => void copySentence(selection.sentence)}><AppIcon name="copy" size={16} />{text("复制", "Copy")}</button>
        <button title={text("剪切并自动生成 AI 摘要：将选取范围的文字发送至已配置模型，可能产生费用。单句点击按原稿段落取范围；拖选保持原范围。", "Cut and generate an AI summary: send the selected text to your configured model; charges may apply. A sentence click uses its source paragraph; a dragged selection stays exact.")} aria-label={text("此操作将选取文字发送至已配置模型，可能产生费用。", "This action sends selected text to your configured model. Charges may apply.")} disabled={clipBusy} onClick={() => void createSentenceClip(selection.sentence)}><AppIcon name="scissors" size={16} />{text("片段", "Clip")}</button>
        <button onClick={() => openSentenceShare(selection.sentence)}><AppIcon name="share-up" size={16} />{text("分享", "Share")}</button>
        <button className="sentence-actions-close" onClick={closeSentenceActions} aria-label={text("关闭操作", "Close actions")}><AppIcon name="circle-x" size={16} /></button>
      </div> : null}
    </div>
    {sharedSentence ? <TranscriptHighlightDialog
      actions={highlightActions}
      sentence={sharedSentence}
      episodeTitle={episodeTitle}
      podcastTitle={podcastTitle || text("本地播客", "Local podcast")}
      podcastImageUrl={podcastImageUrl}
      onClose={closeSharedSentence}
      onNotice={showActionNotice}
    /> : null}
  </section>;
}
