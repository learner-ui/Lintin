import { savedListResponse } from '../player/saved-list-contract.ts';

export type ListKind = 'episodes' | 'podcasts' | 'clips';
export type ListDraft = { name: string; description: string | null; icon: string; kind: ListKind };
export type DeviceSavedList = { id: number; name: string; episodeIDs: number[]; podcastIDs: number[]; clipIDs: string[]; kind: ListKind | null; description: string | null; icon: string };
type Reply = { valueJSON?: string; value?: unknown };
export type SavedListPodcast = { id: number; title: string; image_url: string | null; feed_url: string; following: boolean; starred: boolean; episode_count: number; latest_published_at: string | null;
  list_id?: number | null; list_name?: string | null; author?: string | null; description?: string | null;
  notifications_enabled?: boolean; library_episode_count?: number; resolved_at?: string | null };
export type PodcastStateUpdate = { starred?: boolean; following?: boolean; notifications_enabled?: boolean };
const optionalText = (value: unknown) => value == null || typeof value === 'string';
/** One validator for list members and Podcast Detail: both read the same native projection. */
export function readSavedListPodcast(value: unknown): SavedListPodcast {
  const item = value as SavedListPodcast;
  if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || typeof item.title !== 'string'
    || typeof item.feed_url !== 'string' || typeof item.following !== 'boolean' || typeof item.starred !== 'boolean'
    || !Number.isSafeInteger(item.episode_count) || item.episode_count < 0
    || !optionalText(item.image_url) || !optionalText(item.latest_published_at)
    || (item.list_id != null && (!Number.isSafeInteger(item.list_id) || item.list_id <= 0))
    || !optionalText(item.list_name) || !optionalText(item.author) || !optionalText(item.description) || !optionalText(item.resolved_at)
    || (item.notifications_enabled != null && typeof item.notifications_enabled !== 'boolean')
    || (item.library_episode_count != null && (!Number.isSafeInteger(item.library_episode_count)
      || item.library_episode_count < 0 || item.library_episode_count > item.episode_count))) throw new Error('播客成员数据格式无效。');
  return item;
}
export type SavedListsBridge = {
  all(): Promise<Reply>;
  podcasts(input: { id: number }): Promise<Reply>;
  podcastState(input: PodcastStateUpdate & { id: number; confirmed: true }): Promise<Reply>;
  read(input: { id: number }): Promise<Reply>;
  create(input: ListDraft & { confirmed: true }): Promise<Reply>;
  update(input: Omit<ListDraft, 'kind'> & { id: number; confirmed: true }): Promise<Reply>;
  delete(input: { id: number; confirmed: true }): Promise<Reply>;
  moveEpisode(input: { episodeID: number; listID: number; confirmed: true }): Promise<Reply>;
  removeEpisode(input: { episodeID: number; listID: number; confirmed: true }): Promise<Reply>;
  movePodcast(input: { podcastID: number; listID: number; confirmed: true }): Promise<Reply>;
  removePodcast(input: { podcastID: number; listID: number; confirmed: true }): Promise<Reply>;
  reorder(input: { id: number; episodeIDs: number[]; expectedIDs: number[]; confirmed: true }): Promise<Reply>;
};
function parseList(value: unknown): DeviceSavedList {
  const list = savedListResponse({ schemaVersion: 1, list: value });
  const meta = value as Partial<DeviceSavedList>;
  if ((meta.kind != null && !['episodes', 'podcasts', 'clips'].includes(meta.kind))
    || (meta.description != null && typeof meta.description !== 'string') || typeof meta.icon !== 'string') throw new Error('列表信息格式无效。');
  const podcastIDs = meta.podcastIDs ?? [];
  if (!Array.isArray(podcastIDs) || podcastIDs.some(id => !Number.isSafeInteger(id) || id <= 0)
    || new Set(podcastIDs).size !== podcastIDs.length) throw new Error('播客列表成员格式无效。');
  const clipIDs = meta.clipIDs ?? [];
  if (!Array.isArray(clipIDs) || clipIDs.some(id => typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id))
    || new Set(clipIDs).size !== clipIDs.length) throw new Error('片段列表成员格式无效。');
  return { ...list, podcastIDs, clipIDs, kind: meta.kind ?? null, description: meta.description ?? null, icon: meta.icon };
}

/** Aborting a view suppresses late results; a committed native mutation is not undone. */
export function createSavedListsClient(bridge: SavedListsBridge, requireDevice: () => void) {
  async function request<T>(signal: AbortSignal, run: () => Promise<Reply>, parse: (value: unknown) => T): Promise<T> {
    requireDevice(); signal.throwIfAborted();
    const reply = await run(); signal.throwIfAborted();
    return parse('value' in reply && reply.value !== undefined ? reply.value : JSON.parse(reply.valueJSON ?? 'null'));
  }
  const one = (id: number) => (value: unknown) => {
    const list = parseList(value);
    if (list.id !== id) throw new Error('列表身份不一致。');
    return list;
  };
  return {
    all: (signal: AbortSignal) => request(signal, () => bridge.all(), value => {
      if (!Array.isArray(value)) throw new Error('列表数据格式无效。');
      const lists = value.map(parseList);
      if (new Set(lists.map(list => list.id)).size !== lists.length) throw new Error('列表身份重复。');
      return lists;
    }),
    read: (id: number, signal: AbortSignal) => request(signal, () => bridge.read({ id }), one(id)),
    podcasts: (id: number, signal: AbortSignal) => request(signal, () => bridge.podcasts({ id }), value => {
      if (!Array.isArray(value)) throw new Error('播客成员数据格式无效。');
      const result = value.map(readSavedListPodcast);
      if (new Set(result.map(item => item.id)).size !== result.length) throw new Error('播客成员身份重复。');
      return result;
    }),
    create: (draft: ListDraft, signal: AbortSignal) => request(signal, () => bridge.create({ ...draft, confirmed: true }), parseList),
    podcastState: (id: number, update: PodcastStateUpdate, signal: AbortSignal) => request(signal,
      () => bridge.podcastState({ id, ...update, confirmed: true }), value => {
        if (value !== id) throw new Error('播客身份不一致。');
      }),
    update: (id: number, draft: Omit<ListDraft, 'kind'>, signal: AbortSignal) => request(signal,
      () => bridge.update({ id, name: draft.name, description: draft.description, icon: draft.icon, confirmed: true }), one(id)),
    delete: (id: number, signal: AbortSignal) => request(signal, () => bridge.delete({ id, confirmed: true }), value => {
      if (value !== id) throw new Error('删除的列表身份不一致。');
    }),
    moveEpisode: (episodeID: number, listID: number, signal: AbortSignal) => request(signal,
      () => bridge.moveEpisode({ episodeID, listID, confirmed: true }), one(listID)),
    removeEpisode: (episodeID: number, listID: number, signal: AbortSignal) => request(signal,
      () => bridge.removeEpisode({ episodeID, listID, confirmed: true }), one(listID)),
    movePodcast: (podcastID: number, listID: number, signal: AbortSignal) => request(signal,
      () => bridge.movePodcast({ podcastID, listID, confirmed: true }), one(listID)),
    removePodcast: (podcastID: number, listID: number, signal: AbortSignal) => request(signal,
      () => bridge.removePodcast({ podcastID, listID, confirmed: true }), one(listID)),
    reorder: (id: number, episodeIDs: number[], expectedIDs: number[], signal: AbortSignal) => request(signal,
      () => bridge.reorder({ id, episodeIDs, expectedIDs, confirmed: true }), one(id)),
  };
}
