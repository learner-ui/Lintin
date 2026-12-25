export type SavedEpisodeList = { id: number; name: string; episodeIDs: number[] };

export function savedListResponse(value: unknown): SavedEpisodeList {
  const response = value as { schemaVersion?: number; list?: Partial<SavedEpisodeList> } | null;
  const list = response?.list;
  if (response?.schemaVersion !== 1 || !list || !Number.isSafeInteger(list.id) || Number(list.id) <= 0
    || typeof list.name !== 'string' || !list.name.trim() || !Array.isArray(list.episodeIDs)
    || list.episodeIDs.some(id => !Number.isSafeInteger(id) || id <= 0)
    || new Set(list.episodeIDs).size !== list.episodeIDs.length) throw new Error('无效的原生列表状态。');
  return { id: Number(list.id), name: list.name, episodeIDs: [...list.episodeIDs] };
}
