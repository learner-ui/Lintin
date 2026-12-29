import { structureShownotesHtml } from '../../../../web/app/dashboard/episodes/[id]/shownotes-structure';

/** Publisher HTML presentation port of presentation/episode_text.py.
 * Parse only in an inert template, then emit an allowlist from scratch. Never
 * attach source nodes/attributes to the live document or expose a bridge URL.
 */
const allowed = new Set('a blockquote br em h1 h2 h3 h4 h5 h6 li ol p strong ul'.split(' '));
const blocks = new Set('blockquote h1 h2 h3 h4 h5 h6 li ol p ul'.split(' '));
const blocked = new Set('embed iframe math object script style svg template'.split(' '));
const urlPattern = "https?://[A-Z0-9._~:/?#\\[\\]@!$&'*+,;=%-]+";
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');
const anchor = (href: string, label: string) => `<a href="${escape(href)}" target="_blank" rel="noreferrer noopener">${escape(label)}</a>`;

function safeHref(value: string) {
  const candidate = value.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(candidate)) return null;
  try {
    const url = new URL(candidate);
    if (url.username || url.password || [...candidate].some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return null;
    return candidate;
  } catch { return null; }
}

function safeImage(value: string) {
  try {
    const candidate = value.trim();
    const url = new URL(candidate);
    if (!url.hostname || url.username || url.password) return null;
    if (url.protocol === 'http:' && url.hostname === 'imagev2.xmcdn.com' && !url.port) {
      url.protocol = 'https:'; return url.href;
    }
    return url.protocol === 'https:' ? candidate : null;
  } catch { return null; }
}

function bareLinks(value: string) {
  let result = '', cursor = 0;
  for (const match of value.matchAll(new RegExp(urlPattern, 'gi'))) {
    result += escape(value.slice(cursor, match.index));
    const url = match[0].replace(/[.,;:!?，。；：！？)\]}）】]+$/, '');
    result += safeHref(url) ? anchor(url, url) + escape(match[0].slice(url.length)) : escape(match[0]);
    cursor = match.index + match[0].length;
  }
  return result + escape(value.slice(cursor));
}

function textWithLinks(value: string, insideAnchor: boolean) {
  value = value.replaceAll('企业微信�并发送', '企业微信👇并发送');
  if (insideAnchor) return escape(value);
  const pattern = new RegExp(`(?<label>[^。！？；：，\\n<>]{2,}?)(?<punctuation>[。！？]?)[（(](?<url>${urlPattern})[）)]`, 'gi');
  let result = '', cursor = 0;
  for (const match of value.matchAll(pattern)) {
    let prefix = value.slice(cursor, match.index), label = match.groups!.label;
    if (['打开链接', '查看详情', '点击链接', '请点击链接'].includes(label.trim()) && /[，,]$/.test(prefix.trimEnd())) {
      const trimmed = prefix.trimEnd();
      const boundary = Math.max(...[...'。！？；：\n'].map(mark => trimmed.lastIndexOf(mark)));
      const expansion = trimmed.slice(boundary + 1);
      if (expansion.trim().length > 1 && expansion.trim().length <= 36) { prefix = prefix.slice(0, boundary + 1); label = expansion + label; }
    }
    result += bareLinks(prefix);
    if (safeHref(match.groups!.url)) {
      result += escape(label.match(/^\s*/)?.[0] || '') + anchor(match.groups!.url, label.trim())
        + escape(label.match(/\s*$/)?.[0] || '') + escape(match.groups!.punctuation);
    } else result += escape(match[0]);
    cursor = match.index + match[0].length;
  }
  return result + bareLinks(value.slice(cursor));
}

export function shownotesHTML(source: string | null | undefined, document: Document): string {
  const template = document.createElement('template');
  template.innerHTML = source || '';
  let hasBlock = false;
  function render(node: Node, insideBlock = false, insideAnchor = false): string {
    if (node.nodeType === 3) return textWithLinks(node.textContent || '', insideAnchor);
    if (node.nodeType !== 1) return '';
    const element = node as Element, tag = element.localName;
    if (blocked.has(tag) || element.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
    if (tag === 'img') {
      const src = safeImage(element.getAttribute('src') || '');
      if (!src) return '';
      hasBlock = true;
      return `<img src="${escape(src)}" alt="${escape(element.getAttribute('alt') || '')}" loading="eager" decoding="async" referrerpolicy="no-referrer">`;
    }
    if (tag === 'br') return insideBlock ? '<br>' : '\n';
    const isBlock = blocks.has(tag);
    hasBlock ||= isBlock;
    const children = [...element.childNodes].map(child => render(child, insideBlock || isBlock, insideAnchor || tag === 'a')).join('');
    if (tag === 'a') {
      const href = safeHref(element.getAttribute('href') || '');
      return href ? `<a href="${escape(href)}" target="_blank" rel="noreferrer noopener">${children}</a>` : children;
    }
    return allowed.has(tag) ? `<${tag}>${children}</${tag}>` : children;
  }
  let result = [...template.content.childNodes].map(node => render(node)).join('').trim();
  result = result.replace(/<p>\s*(?:<br>\s*)*<\/p>/g, '')
    .replace(/([^<>。！？；：，]{2,36})<\/p>\s*<p>(<a href="[^"]+" target="_blank" rel="noreferrer noopener">)([^<]{2,36}(?:点击链接|查看详情|打开链接))<\/a>/g, '$2$1$3</a>')
    .replace(/<p>\s*(?:<br>\s*)*(<img\b[^>]*>)\s*(?:<br>\s*)*<\/p>/g, '$1')
    .replace(/(?:<br>\s*)+(?=<img\b)/g, '')
    .replace(/(?:<p>\s*(?:[-*•])\s*.*?<\/p>\s*){2,}/gs, group => '<ul>' + [...group.matchAll(/<p>\s*(?:[-*•])\s*(.*?)<\/p>/gs)].map(match => `<li>${match[1].trim()}</li>`).join('') + '</ul>');
  if (result && !hasBlock) {
    result = plainTextBlocksToHtml(result);
  }
  return structureShownotesHtml(result, document);
}

function plainTextBlocksToHtml(source: string): string {
  const blocks: string[] = [];
  let proseLines: string[] = [];
  let bullets: Array<{ raw: string; text: string }> = [];
  let ordered: Array<{ raw: string; text: string }> = [];

  const flushProse = () => {
    if (proseLines.length > 0) {
      blocks.push(`<p>${proseLines.join('<br>')}</p>`);
      proseLines = [];
    }
  };

  const commitLists = () => {
    if (bullets.length > 0) {
      if (bullets.length >= 2) {
        flushProse();
        blocks.push(`<ul>${bullets.map(item => `<li>${item.text}</li>`).join('')}</ul>`);
      } else {
        proseLines.push(bullets[0].raw);
      }
      bullets = [];
    }
    if (ordered.length > 0) {
      if (ordered.length >= 2) {
        flushProse();
        blocks.push(`<ol>${ordered.map(item => `<li>${item.text}</li>`).join('')}</ol>`);
      } else {
        proseLines.push(ordered[0].raw);
      }
      ordered = [];
    }
  };

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      commitLists();
      flushProse();
      continue;
    }
    const bulletMatch = /^(?:[*•·]|-(?=\s))\s+(.+)$/.exec(line);
    if (bulletMatch) {
      if (ordered.length > 0) commitLists();
      flushProse();
      bullets.push({ raw: line, text: bulletMatch[1].trim() });
      continue;
    }
    const orderedMatch = /^\d+[.)、]\s+(.+)$/.exec(line);
    if (orderedMatch) {
      if (bullets.length > 0) commitLists();
      flushProse();
      ordered.push({ raw: line, text: orderedMatch[1].trim() });
      continue;
    }
    commitLists();
    if (/^【[^】<>]{1,24}】$/.test(line)) {
      flushProse();
      blocks.push(`<h2>${line}</h2>`);
      continue;
    }
    proseLines.push(line);
  }

  commitLists();
  flushProse();
  return blocks.join('');
}
