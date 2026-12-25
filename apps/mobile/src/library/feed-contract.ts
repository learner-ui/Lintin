export type SubscriptionRefresh = { checked: number; changed: number; failed: number };
export type FeedPreview = { title: string; image_url: string | null };
export type FeedResult = { podcastID: number; notModified: boolean; receivedEpisodes: number; skippedItems: number };

export function normalizeFeedURL(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) {
    throw new Error('请输入不含登录信息的 HTTP 或 HTTPS RSS 地址。');
  }
  return url.href;
}

/** Native `refreshSubscriptions` (desktop `refresh-library`): counts of followed feeds checked, changed and failed. */
export function readSubscriptionRefresh(value: unknown): SubscriptionRefresh {
  const row = value && typeof value === 'object' ? value as Partial<SubscriptionRefresh> : null;
  const count = (item: unknown) => Number.isSafeInteger(item) && Number(item) >= 0;
  if (!row || !count(row.checked) || !count(row.changed) || !count(row.failed)
    || Number(row.changed) + Number(row.failed) > Number(row.checked)) throw new Error('无效的订阅刷新结果。');
  return { checked: Number(row.checked), changed: Number(row.changed), failed: Number(row.failed) };
}

export function readFeedResult(value: unknown): FeedResult {
  const row = value && typeof value === 'object' && 'result' in value ? value.result as Partial<FeedResult> | null : null;
  if (!row || !Number.isSafeInteger(row.podcastID) || Number(row.podcastID) <= 0 || typeof row.notModified !== 'boolean'
    || !Number.isSafeInteger(row.receivedEpisodes) || Number(row.receivedEpisodes) < 0
    || !Number.isSafeInteger(row.skippedItems) || Number(row.skippedItems) < 0) throw new Error('无效的 RSS 操作结果。');
  return { podcastID: Number(row.podcastID), notModified: row.notModified, receivedEpisodes: Number(row.receivedEpisodes), skippedItems: Number(row.skippedItems) };
}

/** Native `previewFeed` → the Web preview DTO (`/api/podcasts/import-preview`): title and HTTP(S) artwork only. */
export function readFeedPreview(value: unknown): FeedPreview {
  const row = value && typeof value === 'object' ? value as { title?: unknown; imageURL?: unknown } : null;
  const title = typeof row?.title === 'string' ? row.title.trim() : '';
  if (!row || !title || title.length > 1000 || (row.imageURL != null && typeof row.imageURL !== 'string')) throw new Error('无效的订阅源预览。');
  let image: string | null = null;
  if (typeof row.imageURL === 'string') {
    try { const url = new URL(row.imageURL); image = ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { image = null; }
  }
  return { title, image_url: image };
}
