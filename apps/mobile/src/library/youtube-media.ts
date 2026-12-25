const WATCH = 'https://www.youtube.com/watch?v=';

/** A YouTube episode's stored enclosure is its canonical watch URL (desktop `fetch_youtube`); a real RSS enclosure
 * never is. Returns the video id, or null for any other URL. */
export function youtubeVideoID(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(WATCH)) return null;
  const id = url.slice(WATCH.length);
  return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}
