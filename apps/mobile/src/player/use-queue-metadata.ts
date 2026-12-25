import { useCallback, useEffect, useMemo, useState } from 'react';
import { library, requireDevice } from '../library/native-library-plugin';
import type { CatalogEpisode } from '../library/catalog';
import type { NativeQueue } from './queue-contract';
import { parseQueueFromMetadataKey, queueMetadataKey, readQueueMetadata } from './queue-metadata';

const STALE_QUEUE_ERROR = '队列已变化，正在等待最新状态。';

export function useQueueMetadata(queue: NativeQueue, scope = 'local') {
  const signature = useMemo(
    () => queueMetadataKey(queue, scope),
    [scope, queue.revision, queue.currentEpisodeID, queue.episodeIDs],
  );
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ signature: string; episodes: CatalogEpisode[]; error: string | null }>({ signature: '', episodes: [], error: null });
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const expected = parseQueueFromMetadataKey(signature);
    const load = (retriesLeft: number) => {
      void (async () => {
        requireDevice();
        const episodes = readQueueMetadata(await library.queueMetadata({ libraryScope: scope }), expected);
        if (alive) setResult({ signature, episodes, error: null });
      })().catch(error => {
        if (!alive) return;
        const message = error instanceof Error ? error.message : '队列元数据读取失败。';
        // Rapid queue/play transitions can finish in flight just as native advances revision; quietly re-read.
        if (message === STALE_QUEUE_ERROR && retriesLeft > 0) {
          timer = window.setTimeout(() => { if (alive) load(retriesLeft - 1); }, 60);
          return;
        }
        setResult(previous => ({ ...previous, signature, error: message }));
      });
    };
    load(3);
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [signature, attempt, scope]);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  // Keep known metadata painted during reorder; never invent a record for a newly added member.
  return { episodes: result.episodes.filter(episode => queue.episodeIDs.includes(episode.id)),
    error: result.signature === signature ? result.error : null,
    loading: result.signature !== signature,
    retry };
}
