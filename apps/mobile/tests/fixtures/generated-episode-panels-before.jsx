"use client";
import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Link } from "./episode-split-provider";
import { episodeCoverUrl } from "../../../../web/lib/episode-presentation";
import { useEffect, useState } from "react";
import { AppIcon } from "../../../../web/components/AppIcon";
import { ExpandedPlayerSurface } from "../../../../web/components/GlobalPlayer";
import { useLanguage } from "../../../../web/components/LanguageProvider";
import { usePlayer } from "./episode-split-provider";
import { TranscriptReader } from "../../../../web/app/dashboard/episodes/[id]/transcript-reader";
export function asPlayerEpisode(detail) {
    return {
        id: detail.episode.id,
        title: detail.title,
        podcastTitle: detail.episode.podcast_title,
        imageUrl: episodeCoverUrl(detail.episode),
        durationSeconds: detail.episode.duration_seconds,
        media: {
            kind: detail.media.kind,
            sourceUrl: detail.media.source_url,
            youtubeVideoId: detail.media.youtube_video_id,
        },
    };
}
export function WorkspaceTranscriptPanel({ close, swap, ...readerProps }) {
    const { text } = useLanguage();
    return (_jsxs("aside", { className: "workspace-side-panel", "aria-label": text("逐字稿侧栏", "Transcript side panel"), children: [_jsx("button", { className: "workspace-pane-swap", onClick: swap, "aria-label": text("交换左右两栏", "Swap left and right panes"), title: text("交换左右两栏", "Swap left and right panes"), children: _jsx(AppIcon, { name: "arrow-left-right", size: 18, strokeWidth: 1.8 }) }), _jsxs("section", { className: "workspace-pane-card", children: [_jsxs("header", { className: "workspace-pane-heading", children: [_jsxs("h2", { children: [_jsx(AppIcon, { name: "captions", size: 17 }), text("逐字稿", "Transcript")] }), _jsx("button", { onClick: close, "aria-label": text("关闭逐字稿侧栏", "Close transcript panel"), children: _jsx(AppIcon, { name: "x", size: 18 }) })] }), _jsx("div", { className: "workspace-pane-scroll", children: _jsx(TranscriptReader, { ...readerProps, variant: "panel" }) })] })] }));
}
export function WorkspacePlayerPanel({ detail, activeTime, openTranscript, swap, }) {
    const { text } = useLanguage();
    const player = usePlayer();
    const [fallbackTime, setFallbackTime] = useState(activeTime);
    const current = player.current ?? asPlayerEpisode(detail);
    const hasGlobalCurrent = player.current !== null;
    useEffect(() => player.registerWorkspaceTranscriptHandler(openTranscript), [openTranscript, player.registerWorkspaceTranscriptHandler]);
    const currentTime = hasGlobalCurrent ? player.currentTime : fallbackTime;
    const duration = hasGlobalCurrent ? player.duration : current.durationSeconds || 0;
    const seek = (seconds) => {
        if (hasGlobalCurrent)
            player.seek(seconds);
        else
            setFallbackTime(Math.min(duration || Number.MAX_SAFE_INTEGER, Math.max(0, seconds)));
    };
    const togglePlay = () => {
        if (hasGlobalCurrent)
            player.togglePlay();
        else
            player.playEpisode(current, currentTime);
    };
    return (_jsxs("aside", { className: "workspace-side-panel player-workspace-panel", "aria-label": text("播放中心", "Player center"), children: [_jsx("button", { className: "workspace-pane-swap", onClick: swap, "aria-label": text("交换左右两栏", "Swap left and right panes"), title: text("交换左右两栏", "Swap left and right panes"), children: _jsx(AppIcon, { name: "arrow-left-right", size: 18, strokeWidth: 1.8 }) }), hasGlobalCurrent ? null : (_jsx(ExpandedPlayerSurface, { Link: Link, ariaLabel: text("播放中心播放器", "Player center player"), className: "workspace-player-card", current: current, currentTime: currentTime, duration: duration, playing: hasGlobalCurrent && player.playing, settingsOpen: player.settingsOpen, mediaCommand: player.mediaCommand, text: text, onOpenQueue: player.openQueue, onOpenSettings: player.openSettings, onOpenTranscript: () => openTranscript(current, currentTime), onSeek: seek, onTogglePlay: togglePlay, onMediaTime: player.reportMediaTime, onMediaDuration: player.reportMediaDuration, onMediaPlaying: player.reportMediaPlaying, onMediaEnded: player.reportMediaEnded }))] }));
}
