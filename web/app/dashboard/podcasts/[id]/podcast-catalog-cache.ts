import type { EpisodeListItem } from "../../../../components/EpisodeCard";
import type { CatalogCursor } from "./podcast-catalog-page";

export type CatalogSnapshot = { rows: EpisodeListItem[]; cursor: CatalogCursor<EpisodeListItem>; hasMore: boolean };
const entries = new Map<string, { page: CatalogSnapshot; at: number }>();
export const catalogCacheKey = (scope: string, id: number, sort: string, query: string, ready: boolean) => JSON.stringify([scope, id, sort, query, ready]);
export function readPodcastCatalogCache(key: string, now = Date.now()) {
  const entry = entries.get(key);
  if (!entry || now - entry.at >= 300_000) { entries.delete(key); return null; }
  return entry.page;
}
export function rememberPodcastCatalog(key: string, page: CatalogSnapshot, now = Date.now()) {
  entries.delete(key);
  // Bound both entries and row count, including long search cursors.
  if (page.rows.length + page.cursor.pending.length > 500) return;
  entries.set(key, { page, at: now });
  while (entries.size > 8) entries.delete(entries.keys().next().value!);
}
export function clearPodcastCatalogCache() { entries.clear(); }
