/**
 * Recovers readable paragraph, bullet-list, section-heading, and chapter-timeline
 * structure when upstream feeds or plain-text fallbacks collapse shownotes into
 * an unbroken single-line `<p>` block, while leaving multi-block semantic HTML intact.
 */

const ANCHOR_OR_IMG_RE = /<a\b[^>]*>[\s\S]*?<\/a>|<img\b[^>]*>/gi;
const INLINE_BULLET_SPLIT_RE = /(?:^|(?<=[。！？；：.!?;:」』”"）)]))\s+[*•]\s+/g;
const CJK_TRAILING_PROSE_AFTER_BULLETS_RE = /^([\s\S]*?[。！？!?][」』”"）)]?)\s+((?:【[^】<>]{1,24}】|[\u4e00-\u9fffA-Za-z0-9·《》「」]{2,18}\s+[\u4e00-\u9fff]|[\u4e00-\u9fff][\s\S]{24,})[\s\S]*)$/;
const INLINE_BRACKET_SECTION_RE = /(?<=[。！？；：.!?;:」』”"）)])\s+(?=【[^】<>]{1,24}】)/g;
const TIMELINE_DIVIDER_RE = /\s*——+\s*(?=(?:时间轴|章节|Timeline|Chapters)\s*[：:])/gi;
const CHAPTER_CUE_LOOKAHEAD_RE = /\s+(?=(?:[[(【]?(?:\d{1,2}[:：])?[0-5]?\d[:：][0-5]\d[\])】]?)(?:\s+\S|(?=[A-Za-z\u4e00-\u9fff「『【《])))/g;
const TIMELINE_HEADER_RE = /(?:时间轴|章节|Timeline|Chapters|Shownotes)\s*[：:]/i;
const COLLAPSED_CJK_HEADING_RE = /([。！？][」』”"）)]?)\s+((?=[\u4e00-\u9fffA-Za-z0-9·《》「」]*[\u4e00-\u9fff]{2})[\u4e00-\u9fffA-Za-z0-9·《》「」]{2,18})\s+(?=[\u4e00-\u9fff])/g;
const LEADING_CJK_HEADING_RE = /^((?=[\u4e00-\u9fffA-Za-z0-9·《》「」]*[\u4e00-\u9fff]{2})[\u4e00-\u9fffA-Za-z0-9·《》「」]{2,18})\s+(?=[\u4e00-\u9fff])/;

function protectInlineElements(html: string): { masked: string; restore: (input: string) => string } {
  const tokens: string[] = [];
  const masked = html.replace(ANCHOR_OR_IMG_RE, (match) => {
    const index = tokens.push(match) - 1;
    return `\uE000T${index}\uE001`;
  });
  return {
    masked,
    restore: (input: string) => input.replace(/\uE000T(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? ""),
  };
}

function formatTimelineAndSections(segment: string, isSingleParagraphDoc: boolean, allowLeadingHeading = false): string[] {
  let working = segment.trim();
  if (!working) return [];

  working = working.replace(TIMELINE_DIVIDER_RE, "\n\n—— ");
  working = working.replace(INLINE_BRACKET_SECTION_RE, "\n\n");

  if (allowLeadingHeading) {
    working = working.replace(LEADING_CJK_HEADING_RE, "<h2>$1</h2>\n\n");
  }
  if (isSingleParagraphDoc && working.length > 36) {
    working = working.replace(COLLAPSED_CJK_HEADING_RE, "$1\n\n<h2>$2</h2>\n\n");
  }

  return working
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      if (chunk.startsWith("<h2>") && chunk.endsWith("</h2>")) {
        return chunk;
      }
      const cueMatches = [...chunk.matchAll(CHAPTER_CUE_LOOKAHEAD_RE)];
      const shouldBreakCues = cueMatches.length >= 3 || (cueMatches.length >= 2 && TIMELINE_HEADER_RE.test(chunk));
      const formatted = shouldBreakCues ? chunk.replace(CHAPTER_CUE_LOOKAHEAD_RE, "<br>") : chunk;
      return `<p>${formatted}</p>`;
    });
}

function structureCollapsedParagraphInner(innerHtml: string, isSingleParagraphDoc: boolean): string | null {
  if (!innerHtml || /<(?:br|ul|ol|li|h[1-6]|blockquote|div|table)\b/i.test(innerHtml)) {
    return null;
  }
  const { masked, restore } = protectInlineElements(innerHtml);
  const bulletMatches = [...masked.matchAll(INLINE_BULLET_SPLIT_RE)];

  if (bulletMatches.length >= 2) {
    const blocks: string[] = [];
    const prefix = masked.slice(0, bulletMatches[0].index).trim();
    if (prefix) {
      blocks.push(...formatTimelineAndSections(prefix, isSingleParagraphDoc));
    }

    const rawItems: string[] = [];
    for (let i = 0; i < bulletMatches.length; i += 1) {
      const start = bulletMatches[i].index! + bulletMatches[i][0].length;
      const end = i + 1 < bulletMatches.length ? bulletMatches[i + 1].index! : masked.length;
      const item = masked.slice(start, end).trim();
      if (item) rawItems.push(item);
    }

    let trailingProse = "";
    if (rawItems.length > 0) {
      const lastItem = rawItems[rawItems.length - 1];
      const trailingMatch = CJK_TRAILING_PROSE_AFTER_BULLETS_RE.exec(lastItem);
      if (trailingMatch) {
        rawItems[rawItems.length - 1] = trailingMatch[1].trim();
        trailingProse = trailingMatch[2].trim();
      }
    }

    if (rawItems.length > 0) {
      blocks.push(`<ul>${rawItems.map((item) => `<li>${item}</li>`).join("")}</ul>`);
    }
    if (trailingProse) {
      blocks.push(...formatTimelineAndSections(trailingProse, true, true));
    }
    return restore(blocks.join(""));
  }

  const cueCount = [...masked.matchAll(CHAPTER_CUE_LOOKAHEAD_RE)].length;
  const hasTimelineCues = cueCount >= 3 || (cueCount >= 2 && TIMELINE_HEADER_RE.test(masked));
  const hasInlineBracketSections = INLINE_BRACKET_SECTION_RE.test(masked);
  INLINE_BRACKET_SECTION_RE.lastIndex = 0;
  const hasCollapsedHeading = isSingleParagraphDoc && masked.length > 120 && COLLAPSED_CJK_HEADING_RE.test(masked);
  COLLAPSED_CJK_HEADING_RE.lastIndex = 0;

  if (!hasTimelineCues && !hasInlineBracketSections && !hasCollapsedHeading) {
    return null;
  }

  return restore(formatTimelineAndSections(masked, isSingleParagraphDoc).join(""));
}

export function structureShownotesHtml(html: string | null | undefined): string {
  if (!html) return "";
  const trimmed = html.trim();
  if (!trimmed) return "";

  const hasOtherBlocks = /<(?:ul|ol|li|h[1-6]|blockquote)\b/i.test(trimmed);
  const paragraphMatches = [...trimmed.matchAll(/<p>([\s\S]*?)<\/p>/gi)];
  const isSingleParagraphDoc = !hasOtherBlocks && paragraphMatches.length === 1 && paragraphMatches[0][0].length === trimmed.length;

  return trimmed.replace(/<p>([\s\S]*?)<\/p>/gi, (fullMatch, inner: string) => {
    const structured = structureCollapsedParagraphInner(inner, isSingleParagraphDoc);
    return structured ?? fullMatch;
  });
}
