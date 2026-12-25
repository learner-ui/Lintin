import { memo, type ComponentProps } from 'react';
import { Link } from 'react-router';
import { GlobalPlayer } from '../../../../web/components/GlobalPlayer';
import type { ShellLinkProps } from '../../../../web/components/ShellPlatform';
import { episodePresentation, type CatalogEpisode } from '../library/catalog';
import { resolveResumePosition, toggleMobileEpisodePlayback } from './active-player-snapshot';
import { useMobilePlayerPosition } from './mobile-player-clock';
import type { useNativePlayer } from './use-native-player';
import type { useNativeYouTube } from './use-native-youtube';

function PlayerLink({ href, ...props }: ShellLinkProps) {
  return <Link {...props} to={href} />;
}

type NativePlayerSurfaceProps = Pick<ComponentProps<typeof GlobalPlayer>,
  'collapseButtonRef' | 'compactCoverRef' | 'compactQueueRef' | 'compactTitleRef' | 'settingsTriggerRef'
  | 'expanded' | 'settingsOpen' | 'text' | 'onCollapse' | 'onExpand' | 'onOpenQueue' | 'onOpenSettings' | 'onOpenTranscript'> & {
  episode: CatalogEpisode;
  playback: ReturnType<typeof useNativePlayer>;
  youtube: ReturnType<typeof useNativeYouTube>;
  workspaceMode?: boolean;
};

// All device media is owned by AVPlayer. NativeVideoFrame only attaches a display surface.
const nativeOnlyMedia = () => { throw new Error('Native audio cannot be controlled by a browser media surface.'); };

/** Same Web DOM/CSS. Route and overlay owners supply complete actions, never placeholder buttons. */
export const NativePlayerSurface = memo(function NativePlayerSurface({ episode, playback, youtube, workspaceMode = false, ...surface }: NativePlayerSurfaceProps) {
  const { state, clock, command, play } = playback;
  const isCurrent = state.episodeID === episode.id;
  const livePosition = useMobilePlayerPosition(clock, isCurrent);
  const isColdUnresolvedSelection = state.sequence === 0 && state.episodeID === null && state.status === 'idle';
  if (!isCurrent && !isColdUnresolvedSelection) return null;

  const { player } = episodePresentation(episode);
  const active = isCurrent && ['playing', 'loading', 'buffering'].includes(state.status);
  const currentTime = isCurrent ? livePosition : (resolveResumePosition(episode, state) ?? 0);
  const duration = (isCurrent ? state.duration : null) ?? player.durationSeconds ?? 0;
  const embedded = youtube.active ? youtube : null;

  return <GlobalPlayer {...surface} Link={PlayerLink}
    current={{ ...player, title: (isCurrent ? state.title : null) ?? player.title, media: embedded?.media ?? { kind: 'audio' } }}
    currentTime={currentTime} duration={duration} playing={active}
    // Web PlayerProvider: the YouTube surface stays active in workspace mode.
    queueFeedback={null} mediaCommand={embedded?.mediaCommand ?? null} mediaSurfaceActive={Boolean(embedded)} workspaceMode={workspaceMode}
    videoVisible={embedded?.videoVisible ?? false}
    onSeek={seconds => {
      const clamped = Math.max(0, seconds);
      if (isCurrent && state.status !== 'idle' && state.status !== 'failed') {
        void command('seek', clamped);
      } else {
        void play(episode.id, clamped);
      }
    }}
    onTogglePlay={() => toggleMobileEpisodePlayback(episode, playback)}
    onToggleVideo={embedded?.toggleVideo ?? nativeOnlyMedia} onMediaTime={embedded?.onMediaTime ?? nativeOnlyMedia}
    onMediaDuration={embedded?.onMediaDuration ?? nativeOnlyMedia} onMediaPlaying={embedded?.onMediaPlaying ?? nativeOnlyMedia}
    onMediaEnded={embedded?.onMediaEnded ?? nativeOnlyMedia}
  />;
});
