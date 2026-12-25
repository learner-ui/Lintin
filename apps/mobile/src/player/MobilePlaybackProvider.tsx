import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useNativePlayer } from './use-native-player';
import { useNativeQueue } from './use-native-queue';
import { usePlayerOverlays } from '../../../../web/features/player/use-player-overlays';
import { nativeClips } from '../clips/native-clips';
import { useNativeClipReview } from './use-native-clip-review';
import { useNativeYouTube } from './use-native-youtube';
import { YouTubeSurfaceAdapter } from '../../../../web/components/YouTubePlayerFrame';
import { NativeVideoFrame, NativeVideoPlayback } from './NativeVideoFrame';
import { useCloudMode } from '../cloud/CloudModeProvider';
import { useMobileQuantizedEpisodePosition } from './mobile-player-clock';

type MobilePlayback = {
  playback: ReturnType<typeof useNativePlayer>;
  queue: ReturnType<typeof useNativeQueue>;
  overlays: ReturnType<typeof usePlayerOverlays>;
  clipReview: ReturnType<typeof useNativeClipReview>;
  youtube: ReturnType<typeof useNativeYouTube>;
};

const MobilePlaybackContext = createContext<MobilePlayback | null>(null);
const videoAdapter = { Frame: NativeVideoFrame };

/** One native playback connection across routes; the video adapter attaches to
 * that same engine without creating another audio owner. */
export function MobilePlaybackProvider({ children }: { children: ReactNode }) {
  const { state } = useCloudMode();
  const playback = useNativePlayer(state.scope);
  const queue = useNativeQueue(state.scope);
  const overlays = usePlayerOverlays();
  const clipReview = useNativeClipReview(playback, nativeClips.byIDs);
  const youtube = useNativeYouTube(playback);
  const value = useMemo<MobilePlayback>(
    () => ({ playback, queue, overlays, clipReview, youtube }),
    [playback, queue, overlays, clipReview, youtube],
  );
  return <MobilePlaybackContext.Provider value={value}>
    <NativeVideoPlayback.Provider value={playback}>
      <YouTubeSurfaceAdapter.Provider value={videoAdapter}>{children}</YouTubeSurfaceAdapter.Provider>
    </NativeVideoPlayback.Provider>
  </MobilePlaybackContext.Provider>;
}

export function useMobilePlayback() {
  const value = useContext(MobilePlaybackContext);
  if (!value) throw new Error('Mobile playback requires the application playback provider.');
  return value;
}

export function useMobileEpisodeLivePlayback(episodeID: number): { position: number; duration: number } | undefined {
  const { playback } = useMobilePlayback();
  const isCurrent = playback.state.episodeID === episodeID;
  const quantizedPosition = useMobileQuantizedEpisodePosition(playback.clock, episodeID, isCurrent);
  if (!isCurrent) return undefined;
  return {
    position: quantizedPosition,
    duration: playback.state.duration ?? 0,
  };
}
