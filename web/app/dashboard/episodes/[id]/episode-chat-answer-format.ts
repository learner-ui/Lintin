export type AnswerBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "unordered" | "ordered"; items: string[] }
  | { kind: "follow-ups"; heading: string; items: string[] }
  | { kind: "divider" };

/** Normalize only a recognized recommendation suffix; never rewrite stored output. */
export function normalizeEpisodeAnswer(answer: string): string {
  const source = answer.replace(/\r\n?/g, "\n");
  const marker = [...source.matchAll(/(?:^|\n)[ \t]*(?:#{1,4}[ \t]+)?(?:\*\*)?((?:您|你)是否想了解|Would you like to explore)[：:](?:\*\*)?[ \t]*/gi)].at(-1);
  if (!marker) return source;
  const tail = source.slice(marker.index + marker[0].length).trim();
  if (!/^A[)）]\s*/i.test(tail)) return source;
  const body = source.slice(0, marker.index).trimEnd();
  const options = tail.split(/\s+(?=B[)）]\s*)/i).map((option) => option.replace(/[ \t]*\n[ \t]*/g, " ").trim());
  const heading = /是否/.test(marker[1]) ? "您是否想了解：" : "Would you like to explore:";
  const divider = body && !/(?:^|\n)(?:-{3,}|_{3,}|\*{3,})\s*$/.test(body) ? "\n\n---" : "";
  return `${body}${divider}${body ? "\n\n" : ""}**${heading}**\n${options.join("\n")}`;
}

export function episodeAnswerBlocks(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let paragraph: string[] = [];
  let list: Extract<AnswerBlock, { kind: "unordered" | "ordered" }> | null = null;
  let followUps: Extract<AnswerBlock, { kind: "follow-ups" }> | null = null;
  const flush = () => {
    const text = paragraph.join(" ").trim();
    if (text) blocks.push({ kind: "paragraph", text });
    if (list?.items.length) blocks.push(list);
    paragraph = [];
    list = null;
  };

  for (const rawLine of normalizeEpisodeAnswer(answer).split("\n")) {
    const line = rawLine.trim();
    if (!line) { flush(); continue; }
    if (followUps && /^[AB][)）]\s*/i.test(line)) {
      followUps.items.push(line);
      continue;
    }
    followUps = null;
    if (/^(-{3,}|_{3,}|\*{3,})$/.test(line)) {
      flush();
      blocks.push({ kind: "divider" });
      continue;
    }
    const followUpHeading = /^\*\*((?:您|你)是否想了解[：:]|Would you like to explore:)\*\*$/i.exec(line);
    if (followUpHeading) {
      flush();
      followUps = { kind: "follow-ups", heading: followUpHeading[1], items: [] };
      blocks.push(followUps);
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      continue;
    }
    const unordered = /^(?:[-*•])\s+(.+)$/.exec(line);
    const ordered = /^\d+[.)]\s+(.+)$/.exec(line);
    if (unordered || ordered) {
      const kind = unordered ? "unordered" : "ordered";
      if (paragraph.length || (list && list.kind !== kind)) flush();
      if (!list) list = { kind, items: [] };
      list.items.push((unordered || ordered)?.[1] || line);
      continue;
    }
    if (list) flush();
    paragraph.push(line);
  }
  flush();
  return blocks;
}
