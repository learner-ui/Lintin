"use client";
import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Fragment, useMemo, useRef } from "react";
import { useWorkspaceDesktop } from "../../../../web/features/workspace/use-workspace-layout-preference";
import { createPortal } from "react-dom";
import { AppIcon } from "../../../../web/components/AppIcon";
import { useLanguage } from "../../../../web/components/LanguageProvider";
import { timeLabel } from "../../../../packages/podcast-domain/src/time-label";
import { groupTranscriptBlocks, groupTranscriptTurns, } from "../../../../web/lib/transcript-blocks";
import { TranscriptHighlightDialog } from "../../../../web/app/dashboard/episodes/[id]/transcript-highlight-dialog";
import { findActiveTranscriptSentence } from "../../../../web/app/dashboard/episodes/[id]/transcript/transcript-dom";
import { useTranscriptLocator } from "../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-locator";
import { useTranscriptFollow } from "../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-follow";
import { shouldShowTranscriptFollowLocator } from "../../../../web/app/dashboard/episodes/[id]/transcript/transcript-follow-state";
import { useTranscriptSearch } from "../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-search";
import { useTranscriptSelection } from "../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-selection";
import selectionStyles from "../../../../web/app/dashboard/episodes/[id]/transcript/selection-toolbar.module.css";
import { useTranscriptTools } from "../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-tools";
import { transcriptSpeakerLabel, transcriptSpeakerTone } from "../../../../web/app/dashboard/episodes/[id]/transcript/transcript-speakers";
import { TranscriptTurnHeader } from "../../../../web/app/dashboard/episodes/[id]/transcript/TranscriptTurnHeader";
function transcriptDisplayText(value) {
    return value
        .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1")
        .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\s+([，。！？、；：）】》」』”’])/gu, "$1$2")
        .replace(/([，。！？、；：）】》」』”’])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1")
        .replace(/([（【《「『“‘])\s+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1$2")
        .replace(/\s+([，。！？、；：）】》」』”’])/gu, "$1");
}
export function TranscriptReader({ sentences, activeTime, playing, episodeTitle, podcastTitle, podcastImageUrl, seek, createClip, onMessage, variant = "page", locateTarget = null, onLocateConsumed, followPlayback, onFollowPlaybackChange, translations = new Map(), translationMode = "hidden", displayLanguage = "unknown", speakerNames = {}, }) {
    const { text } = useLanguage();
    const rootRef = useRef(null);
    const desktop = useWorkspaceDesktop();
    const turns = useMemo(() => groupTranscriptTurns(sentences), [sentences]);
    const { actionNotice, closeSentenceActions, closeSharedSentence, clipBusy, copySentence, createSentenceClip, openSentenceShare, readingStageRef, selectTranscriptText, selection, sharedSentence, showActionNotice, } = useTranscriptSelection({
        createClip,
        formatText: transcriptDisplayText,
        rootRef,
        sentences,
        text,
    });
    const displayTextForSentence = useMemo(() => translationMode === "translation_only" && translations.size
        ? (sentence) => translations.get(String(sentence.id)) || sentence.text
        : undefined, [translationMode, translations]);
    const blocks = useMemo(() => groupTranscriptBlocks(sentences, { language: displayLanguage, textForSentence: displayTextForSentence, compact: !desktop }), [desktop, displayLanguage, displayTextForSentence, sentences]);
    const { clearSearch, closeSearch, closeSearchAndRestoreFocus, normalizedSearch, searchInputRef, searchOpen, searchPanelRef, searchQuery, searchResults, searchTriggerRef, setSearchQuery, submitSearch, toggleSearch, } = useTranscriptSearch({ turns: blocks });
    const transcriptDuration = sentences.at(-1)?.end_seconds || 0;
    const activeSentence = findActiveTranscriptSentence(sentences, activeTime);
    const hasTranscriptTools = variant === "page" || variant === "panel";
    const { beginProgrammaticScroll, disableFollowing, followNotice, restorePlaybackFocus: restoreTranscriptPlaybackFocus, resumeFollowing, } = useTranscriptFollow({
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
    const { closeJump, closeTools, copyTranscript, jumpOpen, jumpSeconds, jumpToTranscriptTime, locateTranscriptSentence, moreMenuRef, moreOpen, moreTriggerRef, navigateMoreMenu, openJump, restorePlaybackFocus, toggleMore, updateJumpSeconds, } = useTranscriptTools({
        activeSentence,
        activeTime,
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
    function highlightSearchText(value) {
        if (!normalizedSearch)
            return value;
        const escapedSearch = normalizedSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return value.split(new RegExp(`(${escapedSearch})`, "gi")).map((part, index) => part.toLocaleLowerCase() === normalizedSearch
            ? _jsx("mark", { children: part }, `${part}-${index}`)
            : part);
    }
    const transcriptTools = hasTranscriptTools && sentences.length ? (_jsxs("div", { className: "transcript-tool-rail", "aria-label": text("逐字稿工具", "Transcript tools"), children: [_jsx("button", { ref: searchTriggerRef, className: `ui-glass-control transcript-tool-button${searchOpen ? " active" : ""}`, "data-ui-surface": "glass", "aria-expanded": searchOpen, "aria-label": text("搜索逐字稿", "Search transcript"), title: text("搜索逐字稿", "Search transcript"), onClick: () => { toggleSearch(); closeTools(); }, children: _jsx(AppIcon, { name: "text-search", size: 16 }) }), _jsx("button", { ref: moreTriggerRef, className: `ui-glass-control transcript-tool-button${moreOpen ? " active" : ""}`, "data-ui-surface": "glass", "aria-expanded": moreOpen, "aria-haspopup": "menu", "aria-label": text("更多逐字稿操作", "More transcript actions"), title: text("更多操作", "More actions"), onClick: toggleMore, children: _jsx(AppIcon, { name: "ellipsis", size: 18 }) }), showFollowLocator ? _jsx("button", { className: "ui-glass-control transcript-follow-locator", "data-ui-surface": "glass", "aria-label": text("回到当前播放位置并同步音频", "Return to the current playback position and sync with audio"), title: text("同步音频", "Sync with audio"), onClick: restorePlaybackFocus, children: _jsx(AppIcon, { name: "chevrons-left-right-ellipsis", size: 16 }) }) : null, moreOpen ? _jsxs("div", { ref: moreMenuRef, className: "transcript-more-menu", role: "menu", tabIndex: -1, "aria-label": text("更多逐字稿操作", "More transcript actions"), onKeyDown: navigateMoreMenu, children: [_jsxs("button", { role: "menuitem", onClick: () => void copyTranscript(), children: [_jsx(AppIcon, { name: "copy", size: 16 }), text("复制完整逐字稿", "Copy transcript")] }), _jsxs("button", { role: "menuitem", onClick: openJump, children: [_jsx(AppIcon, { name: "clock", size: 16 }), text("跳转到时间", "Jump to time")] }), _jsx("div", { className: "transcript-menu-separator", role: "separator" }), _jsxs("button", { role: "menuitem", disabled: true, title: text("忠实逐字稿时间轴不可直接偏移", "Faithful transcript timing cannot be offset here"), children: [_jsx(AppIcon, { name: "timer-reset", size: 16 }), text("调整时间偏移", "Adjust offset")] }), _jsx("div", { className: "transcript-menu-separator", role: "separator" }), _jsxs("button", { role: "menuitem", disabled: !selection, onClick: () => { if (selection)
                            openSentenceShare(selection.sentence); closeTools(); }, children: [_jsx(AppIcon, { name: "share", size: 16 }), text("分享高亮", "Share highlight")] })] }) : null] })) : null;
    return _jsxs("section", { ref: rootRef, onPointerUp: selectTranscriptText, className: `sentence-transcript transcript-variant-${variant}`, "aria-label": text("逐句逐字稿", "Sentence-by-sentence transcript"), children: [actionNotice ? _jsxs("div", { className: `transcript-action-toast is-${actionNotice.kind}`, role: actionNotice.kind === "error" ? "alert" : "status", children: [_jsx(AppIcon, { name: actionNotice.kind === "error" ? "info" : "check", size: 20, fill: "currentColor" }), actionNotice.message] }) : null, hasTranscriptTools && followNotice ? _jsxs("div", { className: "transcript-follow-toast", role: "status", children: [_jsx(AppIcon, { name: "eye", size: 15 }), text("与音频同步：开", "Sync with audio: ON")] }) : null, hasTranscriptTools && searchOpen && typeof document !== "undefined" ? createPortal(_jsxs("section", { ref: searchPanelRef, className: "transcript-search-panel", role: "dialog", tabIndex: -1, "aria-label": text("搜索逐字稿", "Search transcript"), children: [_jsxs("header", { children: [_jsx("h2", { children: text("搜索逐字稿", "Search transcript") }), _jsx("button", { type: "button", "aria-label": text("关闭搜索", "Close search"), onClick: closeSearchAndRestoreFocus, children: _jsx(AppIcon, { name: "x", size: 16 }) })] }), _jsxs("form", { onSubmit: submitSearch, children: [_jsx("input", { ref: searchInputRef, value: searchQuery, onChange: (event) => setSearchQuery(event.target.value), placeholder: text("搜索", "Search"), "aria-label": text("搜索内容", "Search text") }), searchQuery ? _jsx("button", { className: "transcript-search-clear", type: "button", "aria-label": text("清空搜索", "Clear search"), onClick: clearSearch, children: _jsx(AppIcon, { name: "x", size: 16 }) }) : null, _jsx("button", { className: "transcript-search-submit", type: "submit", "aria-label": text("开始搜索", "Run search"), children: _jsx(AppIcon, { name: "search", size: 16 }) })] }), _jsx("div", { className: "transcript-search-results", children: !normalizedSearch ? _jsx("p", { children: text("无结果", "No results") }) : searchResults.length ? _jsxs(_Fragment, { children: [_jsx("p", { className: "transcript-search-count", children: text(`显示 ${searchResults.length} 条结果`, `Showing ${searchResults.length} results`) }), _jsx("div", { id: "transcript-search-results", className: "transcript-search-list", children: searchResults.map((turn) => {
                                        const sentence = turn.sentences.find((item) => item.text.toLocaleLowerCase().includes(normalizedSearch)) || turn.sentences[0];
                                        return _jsxs("button", { type: "button", onClick: () => locateTranscriptSentence(sentence), children: [_jsxs("span", { className: "transcript-search-result-copy", children: [_jsx("span", { className: "transcript-search-result-label", children: transcriptSpeakerLabel(turn.speaker, speakerNames) }), _jsx("span", { className: "transcript-search-result-text", children: highlightSearchText(transcriptDisplayText(turn.sentences.map((item) => item.text).join(" "))) })] }), _jsx(AppIcon, { name: "arrow-right", size: 16 })] }, turn.key);
                                    }) })] }) : _jsx("p", { children: text("无结果", "No results") }) })] }), document.body) : null, hasTranscriptTools && jumpOpen ? _jsxs(_Fragment, { children: [_jsx("button", { className: "transcript-dialog-backdrop", "aria-label": text("关闭", "Close"), onClick: closeJump }), _jsxs("section", { className: "transcript-jump-panel", role: "dialog", "aria-modal": "true", "aria-label": text("跳转到时间", "Jump to time"), children: [_jsxs("header", { children: [_jsxs("div", { children: [_jsx("strong", { children: text("跳转到", "Jump to") }), _jsx("small", { children: text("快速定位到本集的具体时间", "Quick locate to a specific time") })] }), _jsx("button", { "aria-label": text("关闭", "Close"), onClick: closeJump, children: _jsx(AppIcon, { name: "x", size: 16 }) })] }), _jsxs("div", { className: "transcript-jump-control", children: [_jsxs("div", { className: "transcript-jump-times", children: [_jsx("span", { children: timeLabel(jumpSeconds) }), _jsx("span", { children: timeLabel(transcriptDuration) })] }), _jsx("input", { type: "range", min: "0", max: Math.max(1, transcriptDuration), step: "1", value: Math.min(jumpSeconds, transcriptDuration || jumpSeconds), onChange: (event) => updateJumpSeconds(Number(event.target.value)), "aria-label": text("目标时间", "Target time") })] }), _jsxs("footer", { children: [_jsx("button", { className: "primary-button", onClick: jumpToTranscriptTime, children: text("定位", "Locate") }), _jsx("button", { onClick: closeJump, children: text("取消", "Cancel") })] })] })] }) : null, _jsxs("div", { ref: readingStageRef, className: "transcript-reading-stage", children: [_jsx("div", { className: "transcript-sentence-list", children: blocks.map((block) => {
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
                            return _jsxs("article", { className: `transcript-turn transcript-visual-block speaker-tone-${speakerTone}${block.startsSpeakerTurn ? " starts-speaker-turn" : ""}${isActive ? " active" : ""}${isLocated ? " located" : ""}`, "aria-current": isActive ? "true" : undefined, "data-transcript-block": block.key, "data-located-sentence-id": isLocated ? locatedSentenceId : undefined, children: [_jsx(TranscriptTurnHeader, { startsSpeakerTurn: block.startsSpeakerTurn, speaker: block.speaker, speakerLabel: speakerLabel, startSeconds: block.start_seconds, onPlay: () => seek(block.start_seconds) }), showSource ? _jsx("p", { className: "transcript-turn-copy", children: block.sentences.map((sentence, blockSentenceIndex) => {
                                            const sentenceIndex = sentences.findIndex((item) => item.id === sentence.id);
                                            const selectionStart = selection ? sentences.findIndex((item) => item.id === selection.startId) : -1;
                                            const selectionEnd = selection ? sentences.findIndex((item) => item.id === selection.endId) : -1;
                                            const isSelected = selectionStart >= 0 && sentenceIndex >= Math.min(selectionStart, selectionEnd) && sentenceIndex <= Math.max(selectionStart, selectionEnd);
                                            const sentenceIsActive = activeSentence?.id === sentence.id;
                                            return _jsxs(Fragment, { children: [_jsx("span", { id: `transcript-sentence-${sentence.id}`, "data-transcript-id": sentence.id, className: `${sentence.kind === "heading" ? "is-heading " : ""}${sentenceIsActive ? "active " : ""}${isSelected ? "selected" : ""}`.trim(), children: transcriptDisplayText(sentence.text) }), blockSentenceIndex < block.sentences.length - 1 ? " " : null] }, sentence.id);
                                        }) }) : null, showTranslation ? _jsx("p", { className: `transcript-turn-translation${!showSource ? " is-translation-only" : ""}`, children: translatedSentences.map(({ sentence, text: translatedText }, translatedIndex) => {
                                            const sentenceIndex = sentences.findIndex((item) => item.id === sentence.id);
                                            const selectionStart = selection ? sentences.findIndex((item) => item.id === selection.startId) : -1;
                                            const selectionEnd = selection ? sentences.findIndex((item) => item.id === selection.endId) : -1;
                                            const isSelected = selectionStart >= 0 && sentenceIndex >= Math.min(selectionStart, selectionEnd) && sentenceIndex <= Math.max(selectionStart, selectionEnd);
                                            const sentenceIsActive = activeSentence?.id === sentence.id;
                                            return _jsxs(Fragment, { children: [_jsx("span", { id: !showSource ? `transcript-sentence-${sentence.id}` : undefined, "data-transcript-translation-id": sentence.id, className: `${sentenceIsActive ? "active " : ""}${isSelected ? "selected" : ""}`.trim(), children: transcriptDisplayText(translatedText) }), translatedIndex < translatedSentences.length - 1 ? " " : null] }, `translation-${sentence.id}`);
                                        }) }) : null] }, block.key);
                        }) }), transcriptTools, selection ? _jsxs("div", { className: `transcript-sentence-actions ${selectionStyles.toolbar}`, style: { left: selection.left, top: selection.top }, role: "toolbar", "aria-label": text("这句话的操作", "Sentence actions"), children: [_jsxs("button", { onClick: () => { const startSeconds = selection.sentence.start_seconds; closeSentenceActions(); seek(startSeconds); }, children: [_jsx(AppIcon, { name: "play", size: 16 }), text("播放", "Play")] }), _jsxs("button", { onClick: () => void copySentence(selection.sentence), children: [_jsx(AppIcon, { name: "copy", size: 16 }), text("复制", "Copy")] }), _jsxs("button", { title: text("剪切并自动生成 AI 摘要：将选取范围的文字发送至已配置模型，可能产生费用。单句点击按原稿段落取范围；拖选保持原范围。", "Cut and generate an AI summary: send the selected text to your configured model; charges may apply. A sentence click uses its source paragraph; a dragged selection stays exact."), "aria-label": text("此操作将选取文字发送至已配置模型，可能产生费用。", "This action sends selected text to your configured model. Charges may apply."), disabled: clipBusy, onClick: () => void createSentenceClip(selection.sentence), children: [_jsx(AppIcon, { name: "scissors", size: 16 }), text("片段", "Clip")] }), _jsxs("button", { onClick: () => openSentenceShare(selection.sentence), children: [_jsx(AppIcon, { name: "share-up", size: 16 }), text("分享", "Share")] }), _jsx("button", { className: "sentence-actions-close", onClick: closeSentenceActions, "aria-label": text("关闭操作", "Close actions"), children: _jsx(AppIcon, { name: "circle-x", size: 16 }) })] }) : null] }), sharedSentence ? _jsx(TranscriptHighlightDialog, { sentence: sharedSentence, episodeTitle: episodeTitle, podcastTitle: podcastTitle || text("本地播客", "Local podcast"), podcastImageUrl: podcastImageUrl, onClose: closeSharedSentence, onNotice: showActionNotice }) : null] });
}
