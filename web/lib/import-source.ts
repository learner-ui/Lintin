/** Input validation only; feed availability is checked by the metadata preview API. */
export function importSourceUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

export type OpmlFeed = {
  url: string; title: string; group: string; selected: boolean;
  visibility: 'public' | 'private'; notifications: boolean;
};

export function parseOpml(source: string, parser: DOMParser): OpmlFeed[] {
  if (source.length > 2_000_000) throw new Error('OPML_FILE_TOO_LARGE');
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('OPML_INVALID');
  const doc = parser.parseFromString(source, 'application/xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName.toLowerCase() !== 'opml') throw new Error('OPML_INVALID');
  const outlines = Array.from(doc.querySelectorAll('body outline[xmlUrl], body outline[xmlurl]'));
  const feeds: OpmlFeed[] = [];
  const seen = new Set<string>();
  for (const node of outlines) {
    const url = importSourceUrl(node.getAttribute('xmlUrl') || node.getAttribute('xmlurl') || '');
    if (!url) throw new Error('OPML_INVALID_URL');
    if (seen.has(url)) continue;
    seen.add(url);
    feeds.push({url, title: node.getAttribute('title') || node.getAttribute('text') || new URL(url).hostname,
      group: node.parentElement?.getAttribute('text') || '', selected: true, visibility: 'public', notifications: false});
    if (feeds.length > 500) throw new Error('OPML_TOO_MANY');
  }
  if (!feeds.length) throw new Error('OPML_EMPTY');
  return feeds;
}
