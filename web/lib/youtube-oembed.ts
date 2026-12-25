/** YouTube details read by the user's browser for a hosted server in mainland China that cannot
 * reach YouTube (user decision 2026-10-29). Only the video URL goes to YouTube's public oEmbed
 * endpoint; the server cleans the answer and keeps a member's import private. */

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);

export type YouTubeBrowserMetadata = {
  title: string;
  author_name?: string;
  author_url?: string;
  thumbnail_url?: string;
};

function parse(value: string): URL | null {
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

export function isYouTubeUrl(value: string): boolean {
  const url = parse(value);
  return Boolean(url && YOUTUBE_HOSTS.has(url.hostname.toLowerCase()));
}

/** Mirrors the server's `youtube_video_id`: youtu.be/<id> and /watch?v=<id> only. */
export function youtubeVideoId(value: string): string | null {
  const url = parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const candidate = url.hostname.toLowerCase() === "youtu.be"
    ? url.pathname.replace(/^\/+/, "").split("/")[0]
    : url.pathname.replace(/\/+$/, "") === "/watch" ? (url.searchParams.get("v") ?? "").trim() : "";
  return candidate && /^[A-Za-z0-9_-]+$/.test(candidate) ? candidate : null;
}

export class YouTubeBrowserReadError extends Error {}

export async function readYouTubeVideo(videoId: string, signal?: AbortSignal): Promise<YouTubeBrowserMetadata> {
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  let response: Response;
  try {
    response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, { signal, credentials: "omit" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new YouTubeBrowserReadError("unreachable");
  }
  if (!response.ok) throw new YouTubeBrowserReadError(response.status === 404 || response.status === 401 ? "unavailable" : "unreachable");
  const data = await response.json() as Record<string, unknown>;
  const text = (key: string) => (typeof data[key] === "string" ? data[key] as string : undefined);
  const title = text("title")?.trim();
  if (!title) throw new YouTubeBrowserReadError("unavailable");
  return { title, author_name: text("author_name"), author_url: text("author_url"), thumbnail_url: text("thumbnail_url") };
}
