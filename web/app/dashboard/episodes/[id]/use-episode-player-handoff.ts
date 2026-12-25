"use client";

import { useCallback, useEffect, useState } from "react";
import {
  usePlayer,
  type PlayerEpisode,
} from "../../../../components/PlayerProvider";
import type { EpisodeDetail, WorkspaceMode, WorkspaceTab } from "./episode-types";
import { asPlayerEpisode } from "./episode-workspace-side-panels";
import { WORKSPACE_DESKTOP_MEDIA_QUERY } from "../../../../features/workspace/workspace-layout-preference";

type EpisodePlaybackClock = {
  activeTime: number;
  setFallbackTime: (seconds: number) => void;
};

type UseEpisodePlayerHandoffOptions = {
  episodeId: number;
  detail: EpisodeDetail | null;
  requestedTime: number;
  playbackClock: EpisodePlaybackClock;
  requestTranscriptLocate: (seconds: number) => void;
  selectWorkspaceMode: (
    mode: WorkspaceMode,
    explicitAnchor?: HTMLElement | null,
  ) => void;
  selectWorkspaceTab: (tab: WorkspaceTab) => void;
};

export function useEpisodePlaybackClock(episodeId: number): EpisodePlaybackClock {
  const player = usePlayer();
  const [fallbackTime, setFallbackTime] = useState(0);
  return {
    activeTime:
      player.current?.id === episodeId ? player.currentTime : fallbackTime,
    setFallbackTime,
  };
}

export function useEpisodePlayerHandoff({
  episodeId,
  detail,
  requestedTime,
  playbackClock,
  requestTranscriptLocate,
  selectWorkspaceMode,
  selectWorkspaceTab,
}: UseEpisodePlayerHandoffOptions) {
  const player = usePlayer();
  const { activeTime, setFallbackTime } = playbackClock;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (Number.isFinite(requestedTime) && requestedTime >= 0) {
        setFallbackTime(requestedTime);
        return;
      }
      if (detail?.episode.id === episodeId) {
        setFallbackTime(detail.state.play_position_seconds || 0);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    detail?.episode.id,
    detail?.state.play_position_seconds,
    episodeId,
    requestedTime,
    setFallbackTime,
  ]);

  const seek = useCallback(
    (seconds?: number | null) => {
      if (
        seconds == null ||
        !Number.isFinite(seconds) ||
        seconds < 0 ||
        !detail
      ) {
        return;
      }
      player.playEpisode(asPlayerEpisode(detail), seconds);
      setFallbackTime(seconds);
    },
    [detail, player, setFallbackTime],
  );

  const locateTranscript = useCallback(
    (seconds?: number | null, anchor?: HTMLElement | null) => {
      if (
        seconds == null ||
        !Number.isFinite(seconds) ||
        seconds < 0 ||
        !detail
      ) {
        return;
      }
      requestTranscriptLocate(seconds);
      if (window.matchMedia(WORKSPACE_DESKTOP_MEDIA_QUERY).matches) {
        selectWorkspaceMode("transcript", anchor);
      } else {
        selectWorkspaceTab("transcript");
      }
    },
    [detail, requestTranscriptLocate, selectWorkspaceMode, selectWorkspaceTab],
  );

  const openPlayerTranscript = useCallback(
    (target: PlayerEpisode, seconds: number) => {
      const targetId = Number(target.id);
      if (!Number.isSafeInteger(targetId) || targetId <= 0) return false;
      const safeSeconds =
        Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
      if (targetId !== episodeId) {
        player.openTranscript({ ...target, id: targetId });
        return true;
      }
      requestTranscriptLocate(safeSeconds);
      selectWorkspaceTab("transcript");
      return true;
    },
    [episodeId, player, requestTranscriptLocate, selectWorkspaceTab],
  );

  return {
    activeTime,
    locateTranscript,
    openPlayerTranscript,
    seek,
  };
}
