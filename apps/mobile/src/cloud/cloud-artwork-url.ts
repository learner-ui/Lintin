const MZSTATIC_HOST_RE = /^(?:is\d+-ssl\.)?mzstatic\.com$/i;
const MZSTATIC_SIZE_SUFFIX_RE = /^(\/image\/thumb\/.+\/)(\d+)x(\d+)(bb(?:-\d+)?|-999)\.(jpe?g|png|webp)$/i;
const MOBILE_MAX_ARTWORK_DIMENSION = 600;

/**
 * Downscales oversized unsigned Apple Podcasts (`*.mzstatic.com/image/thumb/.../3000x3000bb.jpg`
 * or `.../100000x100000-999.jpg`) covers to Apple's official `600x600bb` Retina thumbnail.
 * Cuts per-cover RGBA bitmap RAM in WKWebView from `36.0 MB` (`3000x3000`) to `1.44 MB` (`600x600`)
 * (`96%` reduction) while leaving signed URLs, BBC URLs, and third-party CDNs untouched.
 */
export function optimizeMobileArtworkUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!trimmed.includes('mzstatic.com/image/thumb/')) return raw;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return raw;
    if (!MZSTATIC_HOST_RE.test(parsed.hostname) || parsed.search || parsed.hash) return raw;
    const match = MZSTATIC_SIZE_SUFFIX_RE.exec(parsed.pathname);
    if (!match) return raw;
    const prefix = match[1];
    const width = Number(match[2]);
    const height = Number(match[3]);
    const ext = match[5].toLowerCase();
    if (!Number.isFinite(width) || !Number.isFinite(height) || width !== height) return raw;
    if (width <= MOBILE_MAX_ARTWORK_DIMENSION) return raw;
    return `https://${parsed.host}${prefix}${MOBILE_MAX_ARTWORK_DIMENSION}x${MOBILE_MAX_ARTWORK_DIMENSION}bb.${ext}`;
  } catch {
    return raw;
  }
}

const ARTWORK_OBJECT_KEYS = [
  'episode_image_url',
  'podcast_image_url',
  'artwork_url',
  'image_url',
] as const;

export function optimizeArtworkFieldsInPayload<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(item => {
      const optimized = optimizeArtworkFieldsInPayload(item);
      if (optimized !== item) changed = true;
      return optimized;
    });
    return (changed ? next : value) as T;
  }
  if (!value || typeof value !== 'object') return value;

  const record = value as Record<string, unknown>;
  let clone: Record<string, unknown> | null = null;

  for (const key of ARTWORK_OBJECT_KEYS) {
    const field = record[key];
    if (typeof field === 'string') {
      const optimized = optimizeMobileArtworkUrl(field);
      if (optimized && optimized !== field) {
        clone ??= { ...record };
        clone[key] = optimized;
      }
    }
  }

  for (const nestedKey of ['episodes', 'podcasts', 'collections', 'for_you', 'popular_episodes', 'popular_podcasts', 'latest', 'preview_images']) {
    const nested = record[nestedKey];
    if (Array.isArray(nested)) {
      if (nestedKey === 'preview_images') {
        let arrChanged = false;
        const nextArr = nested.map(item => {
          if (typeof item !== 'string') return item;
          const opt = optimizeMobileArtworkUrl(item) ?? item;
          if (opt !== item) arrChanged = true;
          return opt;
        });
        if (arrChanged) {
          clone ??= { ...record };
          clone[nestedKey] = nextArr;
        }
      } else {
        const optimizedNested = optimizeArtworkFieldsInPayload(nested);
        if (optimizedNested !== nested) {
          clone ??= { ...record };
          clone[nestedKey] = optimizedNested;
        }
      }
    }
  }

  return (clone ?? value) as T;
}
