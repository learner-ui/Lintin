import { memo, type RefObject } from 'react';
import { LibraryEpisodeRowSurface } from '../../../../web/app/dashboard/episodes/library-episode-row-surface';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import type { CatalogEpisode } from './catalog';
import { useMobileEpisodeLivePlayback } from '../player/MobilePlaybackProvider';
import type { NativePlayerState } from '../player/player-contract';
import type { NativeQueue } from '../player/queue-contract';
import { sharedLibraryEpisode } from './shared-library-episode';

/** Device facts feed the existing Web row; the page owns the actual actions dialog. */
export const MobileLibraryEpisodeRow = memo(function MobileLibraryEpisodeRow({ episode, player, queue, menuOpen, triggerRef, onToggleMenu }: {
  episode: CatalogEpisode; player: NativePlayerState; queue: NativeQueue;
  menuOpen: boolean; triggerRef: RefObject<HTMLButtonElement | null>; onToggleMenu: () => void;
}) {
  const item = sharedLibraryEpisode(episode);
  const livePlayback = useMobileEpisodeLivePlayback(episode.id);
  return <LibraryEpisodeRowSurface episode={item} read={Boolean(item.workspace_ready && item.is_read)}
    queued={player.episodeID === episode.id || queue.episodeIDs.includes(episode.id)}
    livePlayback={livePlayback}
    menuOpen={menuOpen} triggerRef={triggerRef} onToggleMenu={onToggleMenu} Link={ShellLink} />;
});
