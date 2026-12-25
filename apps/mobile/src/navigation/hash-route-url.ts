/** Resolve the client route without confusing the bundled resource path with navigation. */
export function hashRouteURL(url: URL): URL {
  const base = new URL(url.href);
  base.hash = '';
  return new URL(url.hash.slice(1) || '/', base);
}
