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
