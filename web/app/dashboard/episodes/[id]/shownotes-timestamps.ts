/** Parse publisher chapter markers without treating URL paths or invalid clocks as cues. */
export function shownotesTimestamps(value: string, duration?: number) {
  const matches: { start: number; end: number; label: string; seconds: number }[] = [];
  const pattern = /(?<![\w/:：.])(?:\d{1,3}[:：])?\d{1,3}[:：]\d{2}(?![\w/:：])/g;
  for (const match of value.matchAll(pattern)) {
    // Plain-text fallback can contain unlinked URLs, including query/fragment clocks.
    if (/(?:https?:\/\/|www\.)\S*$/i.test(value.slice(0, match.index))) continue;
    const parts = match[0].split(/[:：]/).map(Number);
    if (parts.at(-1)! >= 60 || (parts.length === 3 && parts[1] >= 60)) continue;
    const seconds = parts.reduce((total, part) => total * 60 + part, 0);
    if (duration && duration > 0 && seconds >= duration) continue;
    matches.push({ start: match.index, end: match.index + match[0].length, label: match[0], seconds });
  }
  return matches;
}

/**
 * A cue split across inline markup (`<strong>01:</strong>20`) would make extractContents() leave an empty
 * `<strong>` shell that cleanup cannot remove, so every effect re-run (StrictMode, dependency change) adds
 * one. Moving wholly covered inline ancestors into the button keeps enhance → cleanup an exact round trip.
 */
function includeWholeInlineMarkup(range: Range, root: HTMLElement, boundary: string) {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const inline = (node: Node): node is HTMLElement => node !== root && node.nodeType === 1 && !(node as HTMLElement).matches(boundary);
  let first: Node = startContainer;
  if (startOffset === 0) {
    while (first.parentNode && inline(first.parentNode) && first.parentNode.firstChild === first
      && !first.parentNode.contains(endContainer)) first = first.parentNode;
    if (first !== startContainer) range.setStartBefore(first);
  }
  let last: Node = endContainer;
  const length = endContainer.nodeType === 3 ? (endContainer as Text).length : endContainer.childNodes.length;
  if (endOffset === length) {
    while (last.parentNode && inline(last.parentNode) && last.parentNode.lastChild === last
      && !last.parentNode.contains(startContainer)) last = last.parentNode;
    if (last !== endContainer) range.setEndAfter(last);
  }
}

export function enhanceShownotesTimestamps(root: HTMLElement, duration?: number) {
  const document = root.ownerDocument;
  const groups: Text[][] = [];
  let group: Text[] = [];
  const flush = () => { if (group.length) groups.push(group); group = []; };
  const excluded = "a,button,code,pre,script,style";
  const boundary = "p,div,li,ul,ol,blockquote,h1,h2,h3,h4,h5,h6,br,hr";
  function collect(node: Node) {
    if (node.nodeType === 3) { group.push(node as Text); return; }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    if (element.matches(excluded)) { flush(); return; }
    const block = element.matches(boundary);
    if (block) flush();
    for (const child of element.childNodes) collect(child);
    if (block) flush();
  }
  for (const child of root.childNodes) collect(child);
  flush();
  const inserted: HTMLButtonElement[] = [];
  for (const nodes of groups) {
    const value = nodes.map(node => node.data).join("");
    const matches = shownotesTimestamps(value, duration);
    let offset = 0;
    const offsets = nodes.map(node => { const start = offset; offset += node.length; return start; });
    // Work backwards so earlier text offsets remain valid after Range splitting.
    for (const match of matches.reverse()) {
      const start = offsets.findLastIndex(offset => offset <= match.start);
      const end = offsets.findLastIndex(offset => offset < match.end);
      const range = document.createRange();
      range.setStart(nodes[start], match.start - offsets[start]);
      range.setEnd(nodes[end], match.end - offsets[end]);
      includeWholeInlineMarkup(range, root, boundary);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "shownotes-timestamp";
      button.dataset.shownotesSeconds = String(match.seconds);
      button.append(range.extractContents());
      range.insertNode(button);
      inserted.push(button);
    }
  }
  return () => {
    for (const button of inserted) button.replaceWith(...button.childNodes);
    root.normalize();
  };
}
