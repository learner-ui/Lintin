import { normalizeFeedURL } from '../library/feed-contract.ts';

export type FeedImportIntent = { requestID: string; url: string; limit: number; visibility: 'public' | 'private' };
export type FeedImportResult = { schemaVersion: 1; requestID: string; podcastID: number; episodeIDs: number[] };
export type FeedImportBridge = { importFeed(input: FeedImportIntent & { confirmed: true }): Promise<unknown> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateFeedImportIntent(intent: FeedImportIntent): FeedImportIntent {
  const url = normalizeFeedURL(intent.url);
  if (!uuid.test(intent.requestID) || url.length > 2000 || !Number.isSafeInteger(intent.limit)
    || intent.limit < 1 || intent.limit > 100 || !['public', 'private'].includes(intent.visibility)) {
    throw new Error('无效的导入范围。');
  }
  return { requestID: intent.requestID.toUpperCase(), url, limit: intent.limit, visibility: intent.visibility };
}

export function readFeedImportResult(value: unknown, intent: FeedImportIntent): FeedImportResult {
  const row = value && typeof value === 'object' && 'result' in value ? value.result as Partial<FeedImportResult> : null;
  if (!row || row.schemaVersion !== 1 || row.requestID !== intent.requestID.toUpperCase()
    || !Number.isSafeInteger(row.podcastID) || Number(row.podcastID) <= 0
    || !Array.isArray(row.episodeIDs) || row.episodeIDs.length < 1 || row.episodeIDs.length > intent.limit
    || row.episodeIDs.some(id => !Number.isSafeInteger(id) || id <= 0)
    || new Set(row.episodeIDs).size !== row.episodeIDs.length) throw new Error('无效的 RSS 导入结果。');
  return { schemaVersion: 1, requestID: row.requestID, podcastID: Number(row.podcastID), episodeIDs: [...row.episodeIDs] };
}

/** Caller retains its requestID for explicit retry. UI cancellation only discards the response;
 * native metadata publication may already have finished and is safely replayable by the same id. */
export function createFeedImportClient(bridge: FeedImportBridge, requireDevice: () => void) {
  return async (intent: FeedImportIntent, signal: AbortSignal) => {
    requireDevice(); signal.throwIfAborted();
    const input = validateFeedImportIntent(intent);
    const result = await bridge.importFeed({ ...input, confirmed: true });
    signal.throwIfAborted();
    return readFeedImportResult(result, input);
  };
}
