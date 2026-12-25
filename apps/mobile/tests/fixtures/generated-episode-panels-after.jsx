"use client";
import { jsx as _jsx } from "react/jsx-runtime";
import { Link } from "./episode-split-provider";
import { episodeCoverUrl } from "../../../../web/lib/episode-presentation";
import { useEffect, useState } from "react";
import { WorkspaceTranscriptPanelSurface, WorkspacePlayerPanelSurface } from "../../../../web/app/dashboard/episodes/[id]/episode-workspace-panel-surfaces";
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
    return _jsx(WorkspaceTranscriptPanelSurface, { close: close, swap: swap, children: _jsx(TranscriptReader, { ...readerProps, variant: "panel" }) });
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
    return (_jsx(WorkspacePlayerPanelSurface, { swap: swap, children: hasGlobalCurrent ? null : (_jsx(ExpandedPlayerSurface, { Link: Link, ariaLabel: text("播放中心播放器", "Player center player"), className: "workspace-player-card", current: current, currentTime: currentTime, duration: duration, playing: hasGlobalCurrent && player.playing, settingsOpen: player.settingsOpen, mediaCommand: player.mediaCommand, text: text, onOpenQueue: player.openQueue, onOpenSettings: player.openSettings, onOpenTranscript: () => openTranscript(current, currentTime), onSeek: seek, onTogglePlay: togglePlay, onMediaTime: player.reportMediaTime, onMediaDuration: player.reportMediaDuration, onMediaPlaying: player.reportMediaPlaying, onMediaEnded: player.reportMediaEnded })) }));
}
