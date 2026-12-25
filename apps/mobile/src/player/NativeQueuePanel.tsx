import type { CatalogEpisode } from '../library/catalog';
import type { useNativeQueue } from './use-native-queue';
import './native-queue.css';

export function NativeQueuePanel({ queue, episodes, play }: {
  queue: ReturnType<typeof useNativeQueue>; episodes: CatalogEpisode[];
  play: (id: number) => Promise<void>;
}) {
  const byID = new Map(episodes.map(episode => [episode.id, episode]));
  return <>
    {queue.error && <p role="alert">{queue.error}<button disabled={queue.busy} onClick={queue.retry}>重新读取队列</button></p>}
    <details className="native-queue">
    <summary>播放队列（{queue.state.episodeIDs.length}）</summary>
    {!queue.ready && !queue.error && <p role="status">正在读取队列…</p>}
    {queue.ready && !queue.state.episodeIDs.length && <p>队列为空</p>}
    <ol aria-label="队列节目">{queue.state.episodeIDs.map(id => {
      const title = byID.get(id)?.title ?? `节目 ${id}`;
      const current = id === queue.state.currentEpisodeID;
      return <li key={id} aria-current={current ? 'true' : undefined}>
        <button className="native-queue-title" onClick={() => { void play(id); }} aria-label={`队列播放 ${title}`}>{title}{current && <small>当前单集</small>}</button>
        {!current && <button disabled={queue.busy} onClick={() => { void queue.command('remove', id); }} aria-label={`移除 ${title}`}>移除</button>}
      </li>;
    })}</ol>
    </details>
  </>;
}
