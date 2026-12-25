import type { CatalogResolution } from "./catalog-open-surface";

const MAX_ENTRIES = 64;
const TTL_MS = 5 * 60_000;
const entries = new Map<string, { resolution: CatalogResolution; savedAt: number }>();

export function catalogIdentityCacheKey(identity: {
  kind: string;
  collectionId: string;
  trackId: string;
  country: string;
}): string {
  return `${identity.kind}:${identity.collectionId}:${identity.trackId}:${identity.country.toLowerCase()}`;
}

export function readCatalogOpenCache(key: string, now = Date.now()): CatalogResolution | null {
  const entry = entries.get(key);
  if (!entry || now - entry.savedAt >= TTL_MS) {
    entries.delete(key);
    return null;
  }
  entries.delete(key);
  entries.set(key, entry);
  return entry.resolution;
}

export function rememberCatalogOpenCache(key: string, resolution: CatalogResolution, now = Date.now()) {
  entries.delete(key);
  entries.set(key, { resolution, savedAt: now });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
}

export function clearCatalogOpenCache() {
  entries.clear();
}
