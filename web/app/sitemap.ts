import type { MetadataRoute } from "next";
import { headers } from "next/headers";

const apiOrigin = normalizeApiOrigin(
  process.env.PNLAB_API_ORIGIN ?? "http://127.0.0.1:8877",
);

/** Only public preview URLs live in the sitemap; the API is the single source of
 * what is currently public, so a revoked sample drops out on the next read. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const requestHeaders = await headers();
  const rawHost = requestHeaders.get("x-forwarded-host") || requestHeaders.get("host");
  const host = (rawHost || "localhost:3000").replace(/[^A-Za-z0-9.:[\]-]/g, "");
  const base = `${host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https"}://${host}`;
  let payload: {
    samples: number[];
    podcasts: number[];
    episodes: Array<{ id: number; published_at: string | null }>;
  };
  try {
    const response = await fetch(`${apiOrigin}/api/public/sitemap`, { cache: "no-store" });
    if (!response.ok) return [];
    payload = await response.json();
  } catch {
    return [];
  }
  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${base}/dashboard/home` },
    { url: `${base}/dashboard/search` },
    { url: `${base}/dashboard/collections` },
  ];
  const entries: MetadataRoute.Sitemap = [
    ...staticRoutes,
    ...payload.samples.map((id) => ({ url: `${base}/dashboard/episodes/${id}` })),
    ...payload.episodes.map((episode) => ({
      url: `${base}/dashboard/episodes/${episode.id}`,
      ...(episode.published_at ? { lastModified: episode.published_at } : {}),
    })),
    ...payload.podcasts.map((id) => ({ url: `${base}/dashboard/podcasts/${id}` })),
  ];
  return [...new Map(entries.map(item => [item.url, item])).values()];
}

function normalizeApiOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("PNLAB_API_ORIGIN must use http or https");
  }
  return url.origin;
}
