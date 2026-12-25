import { readLibrarySnapshot } from '../library/library-contract.ts';
import { readQueue, type NativeQueue } from './queue-contract.ts';

export function queueMetadataKey(queue: NativeQueue, scope = 'local'): string {
  return `${scope}|${queue.revision}|${queue.currentEpisodeID ?? ''}|${queue.episodeIDs.join(',')}`;
}

export function parseQueueFromMetadataKey(key: string): NativeQueue {
  const parts = key.split('|');
  const revision = Number(parts[1] ?? 0);
  const currentRaw = parts[2] ?? '';
  const idsRaw = parts[3] ?? '';
  return {
    revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    currentEpisodeID: currentRaw ? Number(currentRaw) : null,
    episodeIDs: idsRaw ? idsRaw.split(',').map(Number) : [],
  };
}

export function readQueueMetadata(value: unknown, expected: NativeQueue) {
  const row = value as { schemaVersion?: number; queue?: unknown } | null;
  if (row?.schemaVersion !== 1) throw new Error('队列元数据版本不兼容。');
  const queue = readQueue(row.queue);
  if (queue.revision !== expected.revision || queue.currentEpisodeID !== expected.currentEpisodeID
    || queue.episodeIDs.length !== expected.episodeIDs.length
    || queue.episodeIDs.some((id, index) => id !== expected.episodeIDs[index])) throw new Error('队列已变化，正在等待最新状态。');
  const episodes = readLibrarySnapshot(value);
  if (episodes.length !== queue.episodeIDs.length || episodes.some((episode, index) => episode.id !== queue.episodeIDs[index])) {
    throw new Error('队列元数据缺失或顺序不一致。');
  }
  return episodes;
}
