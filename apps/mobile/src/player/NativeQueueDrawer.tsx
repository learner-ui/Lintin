import { Link } from 'react-router';
import { PlayerQueueDrawer } from '../../../../web/components/PlayerQueueDrawer';
import type { ShellLinkProps } from '../../../../web/components/ShellPlatform';
import { episodePresentation, type CatalogEpisode } from '../library/catalog';
import { useMobilePlayerPosition } from './mobile-player-clock';
import type { useNativePlayer } from './use-native-player';
import type { useNativeQueue } from './use-native-queue';

function QueueLink({ href, ...props }: ShellLinkProps) { return <Link {...props} to={href} />; }

export function NativeQueueDrawer({ queue, playback, episodes, activeEpisode, metadataLoading = false, metadataError, state, onClose, text }: {
  queue: ReturnType<typeof useNativeQueue>;
  playback: ReturnType<typeof useNativePlayer>;
  episodes: CatalogEpisode[];
  activeEpisode?: CatalogEpisode;
  metadataLoading?: boolean;
  metadataError?: string | null;
  state: 'open' | 'closed';
  onClose: () => void;
  text: (zh: string, en: string) => string;
}) {
  const livePosition = useMobilePlayerPosition(playback.clock, playback.state.episodeID != null);
  const byID = new Map(episodes.map(episode => [episode.id, episodePresentation(episode).player]));
  if (activeEpisode && !byID.has(activeEpisode.id)) {
    byID.set(activeEpisode.id, episodePresentation(activeEpisode).player);
  }
  const current = playback.state.episodeID == null ? null : byID.get(playback.state.episodeID) ?? null;
  const members = queue.state.episodeIDs.flatMap(id => byID.get(id) ?? []);
  const incomplete = !metadataLoading && (members.length !== queue.state.episodeIDs.length || (playback.state.episodeID != null && !current));
  return <PlayerQueueDrawer Link={QueueLink} state={state} current={current}
    currentTime={livePosition} duration={playback.state.duration ?? current?.durationSeconds ?? 0}
    queue={members} persistenceError={metadataError ?? (incomplete ? text('队列元数据尚未加载完整。', 'Queue metadata is incomplete.') : queue.error ?? playback.error ?? undefined)}
    onClose={onClose} onClear={queue.clear} onRefresh={queue.refresh}
    onRemoveEpisode={episode => queue.remove(episode.id)}
    onReorder={items => queue.reorder(items.filter(item => item.id !== queue.state.currentEpisodeID).map(item => item.id))}
    onPlayEpisode={episode => { void playback.play(episode.id); }}
    onSave={async name => { await queue.save(name); }} />;
}
