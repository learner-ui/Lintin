import { useMemo } from 'react';
import { useYouTubeMedia } from '../../../../web/features/player/use-youtube-media';
import type { useNativePlayer } from './use-native-player';

const nativeClockOnly = () => { throw new Error('YouTube playback is owned by the native engine.'); };

/** Preserve the shared video visibility preference. No iframe clock or command
 * echo is allowed to overwrite the native resume point. */
export function useNativeYouTube(playback: ReturnType<typeof useNativePlayer>) {
  const { toggleVideo, videoVisible } = useYouTubeMedia();
  const videoID = playback.state.clipReview ? null : playback.state.youtubeVideoID;
  const active = Boolean(videoID && playback.state.episodeID);
  return useMemo(() => ({
    active,
    media: videoID ? { kind: 'youtube' as const, youtubeVideoId: videoID, sourceUrl: `https://www.youtube.com/watch?v=${videoID}` } : null,
    mediaCommand: null,
    videoVisible,
    toggleVideo,
    onMediaTime: nativeClockOnly,
    onMediaDuration: nativeClockOnly,
    onMediaPlaying: nativeClockOnly,
    onMediaEnded: nativeClockOnly,
  }), [active, toggleVideo, videoID, videoVisible]);
}
