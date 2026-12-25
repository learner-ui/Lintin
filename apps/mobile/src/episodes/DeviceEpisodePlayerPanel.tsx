import { useState } from 'react';
import { ExpandedPlayerSurface } from '../../../../web/components/GlobalPlayer';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import { WorkspacePlayerPanelSurface } from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-panel-surfaces';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { episodePresentation } from '../library/catalog';
import type { EpisodeMetadata } from '../library/episode-reader';

/** A local preview cursor until explicit play; the persistent Native surface takes over then. */
export function DeviceEpisodePlayerPanel({ episode, activeTime, swap, openTranscript }: {
  episode: EpisodeMetadata; activeTime: number; swap: () => void; openTranscript: (seconds: number) => void;
}) {
  const { playback, overlays } = useMobilePlayback();
  const { text } = useLanguage();
  const [selectedPosition, setSelectedPosition] = useState<number | null>(null);
  const position = selectedPosition ?? activeTime;
  const current = episodePresentation(episode).player;
  return <WorkspacePlayerPanelSurface swap={swap}>
    {playback.state.episodeID ? null : <ExpandedPlayerSurface Link={ShellLink}
      ariaLabel={text('播放中心播放器', 'Player center player')} className="workspace-player-card"
      current={current} currentTime={position} duration={current.durationSeconds ?? 0} playing={false}
      settingsOpen={overlays.settingsPresence === 'open'} settingsTriggerRef={overlays.settingsTriggerRef}
      mediaSurfaceActive={false} text={text} onOpenQueue={overlays.openQueueDrawer} onOpenSettings={overlays.openSettings}
      onOpenTranscript={() => openTranscript(position)}
      onSeek={seconds => setSelectedPosition(Math.max(0, Math.min(current.durationSeconds || Number.MAX_SAFE_INTEGER, seconds)))}
      onTogglePlay={() => { void playback.play(episode.id, selectedPosition ?? undefined); }} />}
  </WorkspacePlayerPanelSurface>;
}
