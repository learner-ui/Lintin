export type NativeQueue = { revision: number; episodeIDs: number[]; currentEpisodeID: number | null };
export const emptyQueue: NativeQueue = { revision: 0, episodeIDs: [], currentEpisodeID: null };

export function readQueue(value: unknown): NativeQueue {
  const row = value as Partial<NativeQueue> | null;
  if (!row || !Number.isSafeInteger(row.revision) || Number(row.revision) < 0
    || !Array.isArray(row.episodeIDs) || row.episodeIDs.length > 10000
    || row.episodeIDs.some(id => !Number.isSafeInteger(id) || id <= 0)
    || new Set(row.episodeIDs).size !== row.episodeIDs.length
    || (row.currentEpisodeID != null && !row.episodeIDs.includes(row.currentEpisodeID))) {
    throw new Error('无效的原生队列状态。');
  }
  return { revision: Number(row.revision), episodeIDs: [...row.episodeIDs], currentEpisodeID: row.currentEpisodeID ?? null };
}

export function latestQueue(current: NativeQueue, incoming: NativeQueue) {
  return incoming.revision < current.revision ? current : incoming;
}

export function queueResponse(value: unknown) {
  if (!value || typeof value !== 'object' || !('queue' in value)) throw new Error('缺少原生队列状态。');
  return readQueue(value.queue);
}

/** Reorder only the displayed non-current members; never add/remove via a stale drag. */
export function queueOrderRequest(state: NativeQueue, episodeIDs: number[]) {
  const current = readQueue(state);
  const members = current.episodeIDs.filter(id => id !== current.currentEpisodeID);
  if (episodeIDs.length !== members.length || new Set(episodeIDs).size !== episodeIDs.length
    || episodeIDs.some(id => !members.includes(id))) throw new Error('队列已变化，请刷新后重试。');
  return { episodeIDs: [...episodeIDs], expectedRevision: current.revision };
}
