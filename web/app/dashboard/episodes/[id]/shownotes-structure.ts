/**
 * Recovers readable paragraph, bullet-list, section-heading, and chapter-timeline
 * structure when upstream feeds or plain-text fallbacks collapse shownotes into
 * an unbroken single-line `<p>` block, while leaving multi-block semantic HTML intact.
 *
 * Operates directly on parsed DOM nodes (no Private Use Area sentinel tokens and
 * no post-sanitization regex HTML rewriting).
 */

const INLINE_BULLET_SPLIT_RE = /(?:^|(?<=[。！？；：.!?;:」』”"）)]))\s+[*•]\s+/g;
const CJK_TRAILING_PROSE_AFTER_BULLETS_RE = /^([\s\S]*?[。！？!?][」』”"）)]?)\s+((?:【[^】<>]{1,24}】|[\u4e00-\u9fffA-Za-z0-9·《》「」]{2,18}\s+[\u4e00-\u9fff]|[\u4e00-\u9fff][\s\S]{24,})[\s\S]*)$/;
const INLINE_BRACKET_SECTION_RE = /(?<=[。！？；：.!?;:」』”"）)])\s+(?=【[^】<>]{1,24}】)/g;
const TIMELINE_DIVIDER_RE = /\s*——+\s*(?=(?:时间轴|章节|Timeline|Chapters)\s*[：:])/gi;
const CHAPTER_CUE_LOOKAHEAD_RE = /\s+(?=(?:[[(【]?(?:\d{1,2}[:：])?[0-5]?\d[:：][0-5]\d[\])】]?)(?:\s+\S|(?=[A-Za-z\u4e00-\u9fff「『【《])))/g;
const TIMELINE_HEADER_RE = /(?:时间轴|章节|Timeline|Chapters|Shownotes)\s*[：:]/i;
const COLLAPSED_CJK_HEADING_RE = /([。！？][」』”"）)]?)\s+((?=[\u4e00-\u9fffA-Za-z0-9·《》「」]*[\u4e00-\u9fff]{2})[\u4e00-\u9fffA-Za-z0-9·《》「」]{2,18})\s+(?=[\u4e00-\u9fff])/g;
const LEADING_CJK_HEADING_RE = /^((?=[\u4e00-\u9fffA-Za-z0-9·《》「」]*[\u4e00-\u9fff]{2})[\u4e00-\u9fffA-Za-z0-9·《》「」]{2,18})\s+(?=[\u4e00-\u9fff])/;

const SKIP_PARAGRAPH_DESCENDANTS = new Set([
  "br",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "div",
  "table",
]);

const OTHER_BLOCK_TAGS = new Set(["ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);

type InlinePart = { kind: "text"; text: string } | { kind: "node"; node: Node };

type PartPos = { partIndex: number; offset: number };

type ChunkBlock = { kind: "heading"; text: string } | { kind: "paragraph"; parts: InlinePart[] };

let cachedNodeDoc: Document | null | undefined;

function getFallbackDocument(): Document | null {
  if (typeof document !== "undefined") return document;
  if (cachedNodeDoc !== undefined) return cachedNodeDoc;
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    if (typeof getBuiltin !== "function") {
      cachedNodeDoc = null;
      return null;
    }
    const mod = getBuiltin("node:module") as { createRequire: (url: string) => NodeRequire };
    const req = mod.createRequire(import.meta.url);
    const { JSDOM } = req("jsdom") as { JSDOM: new (html: string) => { window: { document: Document } } };
    cachedNodeDoc = new JSDOM("<!DOCTYPE html><html><body></body></html>").window.document;
    return cachedNodeDoc;
  } catch {
    cachedNodeDoc = null;
    return null;
  }
}

function hasAnyTag(root: Node, tags: Set<string>): boolean {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 1) {
      const el = child as Element;
      if (tags.has(el.localName.toLowerCase())) return true;
      if (hasAnyTag(el, tags)) return true;
    }
  }
  return false;
}

function collectInlineParts(element: Element): InlinePart[] {
  const parts: InlinePart[] = [];
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 3) {
      const text = child.textContent ?? "";
      if (!text) continue;
      const prev = parts[parts.length - 1];
      if (prev && prev.kind === "text") {
        prev.text += text;
      } else {
        parts.push({ kind: "text", text });
      }
    } else if (child.nodeType === 1) {
      parts.push({ kind: "node", node: child });
    }
  }
  return parts;
}

function trimParts(parts: InlinePart[]): InlinePart[] {
  const result: InlinePart[] = parts.map((part) => (part.kind === "text" ? { kind: "text", text: part.text } : part));
  while (result.length > 0 && result[0].kind === "text") {
    result[0].text = result[0].text.trimStart();
    if (!result[0].text) {
      result.shift();
    } else {
      break;
    }
  }
  while (result.length > 0 && result[result.length - 1].kind === "text") {
    const last = result[result.length - 1] as { kind: "text"; text: string };
    last.text = last.text.trimEnd();
    if (!last.text) {
      result.pop();
    } else {
      break;
    }
  }
  return result;
}

function sliceParts(parts: InlinePart[], start: PartPos, end: PartPos): InlinePart[] {
  const sliced: InlinePart[] = [];
  for (let i = start.partIndex; i <= end.partIndex && i < parts.length; i += 1) {
    const part = parts[i];
    if (part.kind === "node") {
      if (i > start.partIndex || start.offset === 0) {
        if (i < end.partIndex || end.offset > 0) {
          sliced.push(part);
        }
      }
      continue;
    }
    const from = i === start.partIndex ? start.offset : 0;
    const to = i === end.partIndex ? end.offset : part.text.length;
    if (to > from) {
      sliced.push({ kind: "text", text: part.text.slice(from, to) });
    }
  }
  return sliced;
}

function totalTextLength(parts: InlinePart[]): number {
  let len = 0;
  for (const part of parts) {
    if (part.kind === "text") len += part.text.length;
  }
  return len;
}

function countRegexMatchesInParts(parts: InlinePart[], regex: RegExp): number {
  let count = 0;
  for (const part of parts) {
    if (part.kind !== "text") continue;
    const re = new RegExp(regex.source, regex.flags);
    count += [...part.text.matchAll(re)].length;
  }
  return count;
}

function testRegexInParts(parts: InlinePart[], regex: RegExp): boolean {
  for (const part of parts) {
    if (part.kind !== "text") continue;
    const re = new RegExp(regex.source, regex.flags.replace("g", ""));
    if (re.test(part.text)) return true;
  }
  return false;
}

function appendPartsWithOptionalCueBreaks(
  target: Element,
  parts: InlinePart[],
  breakCues: boolean,
  doc: Document,
) {
  for (const part of parts) {
    if (part.kind === "node") {
      target.appendChild(part.node);
      continue;
    }
    if (!breakCues) {
      if (part.text) target.appendChild(doc.createTextNode(part.text));
      continue;
    }
    const re = new RegExp(CHAPTER_CUE_LOOKAHEAD_RE.source, CHAPTER_CUE_LOOKAHEAD_RE.flags);
    let cursor = 0;
    for (const match of part.text.matchAll(re)) {
      const idx = match.index ?? 0;
      if (idx > cursor) {
        target.appendChild(doc.createTextNode(part.text.slice(cursor, idx)));
      }
      target.appendChild(doc.createElement("br"));
      cursor = idx + match[0].length;
    }
    if (cursor < part.text.length) {
      target.appendChild(doc.createTextNode(part.text.slice(cursor)));
    }
  }
}

function splitPartsOnParagraphBreaks(parts: InlinePart[]): InlinePart[][] {
  const paragraphs: InlinePart[][] = [];
  let current: InlinePart[] = [];
  const flush = () => {
    const trimmed = trimParts(current);
    if (trimmed.length > 0) paragraphs.push(trimmed);
    current = [];
  };

  for (const part of parts) {
    if (part.kind === "node") {
      current.push(part);
      continue;
    }
    const segments = part.text.split(/\n{2,}/);
    for (let i = 0; i < segments.length; i += 1) {
      if (i > 0) flush();
      if (segments[i]) {
        current.push({ kind: "text", text: segments[i] });
      }
    }
  }
  flush();
  return paragraphs;
}

function splitParagraphOnCollapsedHeadings(parts: InlinePart[]): ChunkBlock[] {
  const blocks: ChunkBlock[] = [];
  let current: InlinePart[] = [];
  const flushParagraph = () => {
    const trimmed = trimParts(current);
    if (trimmed.length > 0) blocks.push({ kind: "paragraph", parts: trimmed });
    current = [];
  };

  for (const part of parts) {
    if (part.kind === "node") {
      current.push(part);
      continue;
    }
    const re = new RegExp(COLLAPSED_CJK_HEADING_RE.source, COLLAPSED_CJK_HEADING_RE.flags);
    let cursor = 0;
    for (const match of part.text.matchAll(re)) {
      const idx = match.index ?? 0;
      const before = part.text.slice(cursor, idx) + match[1];
      if (before) current.push({ kind: "text", text: before });
      flushParagraph();
      blocks.push({ kind: "heading", text: match[2] });
      cursor = idx + match[0].length;
    }
    const tail = part.text.slice(cursor);
    if (tail) current.push({ kind: "text", text: tail });
  }
  flushParagraph();
  return blocks;
}

function formatTimelineAndSections(
  rawParts: InlinePart[],
  isSingleParagraphDoc: boolean,
  allowLeadingHeading: boolean,
  doc: Document,
): Node[] {
  const workingParts = trimParts(rawParts);
  if (workingParts.length === 0) return [];

  // Normalize timeline dividers and inline bracket sections into paragraph breaks inside text parts.
  const normalizedParts: InlinePart[] = workingParts.map((part) => {
    if (part.kind === "node") return part;
    let text = part.text.replace(TIMELINE_DIVIDER_RE, "\n\n—— ");
    text = text.replace(INLINE_BRACKET_SECTION_RE, "\n\n");
    return { kind: "text", text };
  });

  const blocks: ChunkBlock[] = [];
  let leadParts = normalizedParts;

  if (allowLeadingHeading && leadParts.length > 0 && leadParts[0].kind === "text") {
    const leadMatch = LEADING_CJK_HEADING_RE.exec(leadParts[0].text);
    if (leadMatch) {
      blocks.push({ kind: "heading", text: leadMatch[1] });
      const restText = leadParts[0].text.slice(leadMatch[0].length);
      leadParts = restText ? [{ kind: "text", text: restText }, ...leadParts.slice(1)] : leadParts.slice(1);
    }
  }

  const totalLen = totalTextLength(leadParts);
  for (const paraParts of splitPartsOnParagraphBreaks(leadParts)) {
    if (isSingleParagraphDoc && totalLen > 36) {
      blocks.push(...splitParagraphOnCollapsedHeadings(paraParts));
    } else {
      blocks.push({ kind: "paragraph", parts: paraParts });
    }
  }

  const nodes: Node[] = [];
  for (const block of blocks) {
    if (block.kind === "heading") {
      const h2 = doc.createElement("h2");
      h2.textContent = block.text;
      nodes.push(h2);
      continue;
    }
    const cueCount = countRegexMatchesInParts(block.parts, CHAPTER_CUE_LOOKAHEAD_RE);
    const shouldBreakCues = cueCount >= 3 || (cueCount >= 2 && testRegexInParts(block.parts, TIMELINE_HEADER_RE));
    const p = doc.createElement("p");
    appendPartsWithOptionalCueBreaks(p, block.parts, shouldBreakCues, doc);
    nodes.push(p);
  }
  return nodes;
}

function splitTrailingProse(itemParts: InlinePart[]): { item: InlinePart[]; trailing: InlinePart[] } | null {
  for (let i = 0; i < itemParts.length; i += 1) {
    const part = itemParts[i];
    if (part.kind !== "text") continue;
    const match = CJK_TRAILING_PROSE_AFTER_BULLETS_RE.exec(part.text);
    if (!match) continue;
    const itemHead = trimParts([
      ...itemParts.slice(0, i),
      { kind: "text", text: match[1] },
    ]);
    const trailing = trimParts([
      { kind: "text", text: match[2] },
      ...itemParts.slice(i + 1),
    ]);
    return { item: itemHead, trailing };
  }
  return null;
}

function structureCollapsedParagraph(paragraph: Element, isSingleParagraphDoc: boolean, doc: Document): Node[] | null {
  if (paragraph.childNodes.length === 0 || hasAnyTag(paragraph, SKIP_PARAGRAPH_DESCENDANTS)) {
    return null;
  }

  const parts = collectInlineParts(paragraph);
  if (parts.length === 0) return null;

  const bulletMatches: Array<{ partIndex: number; index: number; length: number }> = [];
  for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
    const part = parts[partIndex];
    if (part.kind !== "text") continue;
    const re = new RegExp(INLINE_BULLET_SPLIT_RE.source, INLINE_BULLET_SPLIT_RE.flags);
    for (const match of part.text.matchAll(re)) {
      bulletMatches.push({
        partIndex,
        index: match.index ?? 0,
        length: match[0].length,
      });
    }
  }

  if (bulletMatches.length >= 2) {
    const nodes: Node[] = [];
    const first = bulletMatches[0];
    const prefix = trimParts(
      sliceParts(parts, { partIndex: 0, offset: 0 }, { partIndex: first.partIndex, offset: first.index }),
    );
    if (prefix.length > 0) {
      nodes.push(...formatTimelineAndSections(prefix, isSingleParagraphDoc, false, doc));
    }

    const rawItems: InlinePart[][] = [];
    const endOfParts: PartPos = {
      partIndex: parts.length - 1,
      offset: parts[parts.length - 1].kind === "text" ? (parts[parts.length - 1] as { kind: "text"; text: string }).text.length : 1,
    };

    for (let i = 0; i < bulletMatches.length; i += 1) {
      const current = bulletMatches[i];
      const startPos: PartPos = { partIndex: current.partIndex, offset: current.index + current.length };
      const endPos: PartPos =
        i + 1 < bulletMatches.length
          ? { partIndex: bulletMatches[i + 1].partIndex, offset: bulletMatches[i + 1].index }
          : endOfParts;
      const item = trimParts(sliceParts(parts, startPos, endPos));
      if (item.length > 0) rawItems.push(item);
    }

    let trailingProse: InlinePart[] = [];
    if (rawItems.length > 0) {
      const split = splitTrailingProse(rawItems[rawItems.length - 1]);
      if (split) {
        rawItems[rawItems.length - 1] = split.item;
        trailingProse = split.trailing;
      }
    }

    if (rawItems.length > 0) {
      const ul = doc.createElement("ul");
      for (const itemParts of rawItems) {
        const li = doc.createElement("li");
        appendPartsWithOptionalCueBreaks(li, itemParts, false, doc);
        ul.appendChild(li);
      }
      nodes.push(ul);
    }

    if (trailingProse.length > 0) {
      nodes.push(...formatTimelineAndSections(trailingProse, true, true, doc));
    }
    return nodes;
  }

  const cueCount = countRegexMatchesInParts(parts, CHAPTER_CUE_LOOKAHEAD_RE);
  const hasTimelineCues = cueCount >= 3 || (cueCount >= 2 && testRegexInParts(parts, TIMELINE_HEADER_RE));
  const hasInlineBracketSections = testRegexInParts(parts, INLINE_BRACKET_SECTION_RE);
  const hasCollapsedHeading =
    isSingleParagraphDoc && totalTextLength(parts) > 120 && testRegexInParts(parts, COLLAPSED_CJK_HEADING_RE);

  if (!hasTimelineCues && !hasInlineBracketSections && !hasCollapsedHeading) {
    return null;
  }

  return formatTimelineAndSections(parts, isSingleParagraphDoc, false, doc);
}

/**
 * Structures collapsed `<p>` blocks directly inside a parsed DocumentFragment
 * without string serialization, regex HTML rewriting, or sentinel characters.
 */
export function structureShownotesFragment(fragment: DocumentFragment, doc: Document): DocumentFragment {
  const hasOtherBlocks = hasAnyTag(fragment, OTHER_BLOCK_TAGS);
  const meaningfulChildren = Array.from(fragment.childNodes).filter(
    (node) => !(node.nodeType === 3 && !(node.textContent ?? "").trim()),
  );
  const isSingleParagraphDoc =
    !hasOtherBlocks &&
    meaningfulChildren.length === 1 &&
    meaningfulChildren[0].nodeType === 1 &&
    (meaningfulChildren[0] as Element).localName.toLowerCase() === "p";

  const paragraphs: Element[] = [];
  const collectParagraphs = (root: Node) => {
    for (const child of Array.from(root.childNodes)) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (el.localName.toLowerCase() === "p") {
        paragraphs.push(el);
      } else {
        collectParagraphs(el);
      }
    }
  };
  collectParagraphs(fragment);

  for (const paragraph of paragraphs) {
    const replacement = structureCollapsedParagraph(paragraph, isSingleParagraphDoc, doc);
    if (!replacement || !paragraph.parentNode) continue;
    const parent = paragraph.parentNode;
    for (const node of replacement) {
      parent.insertBefore(node, paragraph);
    }
    parent.removeChild(paragraph);
  }

  return fragment;
}

export function structureShownotesHtml(html: string | null | undefined, explicitDoc?: Document): string {
  if (!html) return "";
  const trimmed = html.trim();
  if (!trimmed) return "";

  const doc = explicitDoc ?? getFallbackDocument();
  if (!doc) return trimmed;

  const template = doc.createElement("template");
  template.innerHTML = trimmed;
  structureShownotesFragment(template.content, doc);
  return template.innerHTML;
}
