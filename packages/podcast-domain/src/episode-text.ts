/** Desktop `presentation/episode_text.py` list projection: `truncate_text(plain_text(description), 260)`, the
 * summary Web rows receive from `/api/episodes`. The device maps raw RSS HTML, so it applies the same projection. */

// Python `str.split()` whitespace (differs from JS `\s`: adds \x1c-\x1f and \x85, excludes U+FEFF).
const WHITESPACE = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”',
  bdquo: '„', hellip: '…', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™',
  deg: '°', plusmn: '±', times: '×', divide: '÷', laquo: '«', raquo: '»', iexcl: '¡',
  iquest: '¿', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶',
  shy: '\u00ad', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ouml: 'ö', uuml: 'ü',
  auml: 'ä', ccedil: 'ç', ntilde: 'ñ', zwj: '\u200d', zwnj: '\u200c', lrm: '\u200e', rlm: '\u200f',
};

/** `html.unescape` for numeric references and the named entities RSS text uses (unknown names stay as written). */
export function unescapeHTML(value: string): string {
  return value.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);?/g, (match, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
    }
    return match.endsWith(';') || body in NAMED ? NAMED[body] ?? match : match;
  });
}

/** `plain_text`: unescape, then keep only text data (as Python `HTMLParser`), whitespace-collapsed pieces joined by spaces. */
export function plainTextParts(value: string | null | undefined): string {
  const source = unescapeHTML(value || '');
  const pieces = source
    // Comments, declarations and processing instructions carry no data; a trailing unclosed tag is never emitted.
    .replace(/<!--[\s\S]*?(-->|$)/g, '\u0000').replace(/<[!?][^>]*>/g, '\u0000')
    .replace(/<\/?[A-Za-z][^>]*>/g, '\u0000').replace(/<\/?[A-Za-z][^>]*$/, '\u0000')
    .split('\u0000');
  return pieces.map(piece => unescapeHTML(piece).split(WHITESPACE).filter(Boolean).join(' ')).filter(Boolean).join(' ');
}

/** `truncate_text`: at most `limit` code points, cut after the last sentence mark in the second half, else "…". */
export function truncateText(value: string, limit = 240): string {
  const text = value.split(WHITESPACE).filter(Boolean).join(' ');
  const points = Array.from(text);
  if (points.length <= limit) return text;
  const clipped = points.slice(0, limit);
  for (const punctuation of ['。', '！', '？', ';', '；']) {
    const boundary = clipped.lastIndexOf(punctuation);
    if (boundary >= Math.floor(limit / 2)) return clipped.slice(0, boundary + 1).join('');
  }
  return clipped.join('').replace(/[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/, '') + '…';
}

export function listDescription(value: string | null | undefined): string {
  return truncateText(plainTextParts(value), 260);
}
