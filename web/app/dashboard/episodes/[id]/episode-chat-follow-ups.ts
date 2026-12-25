type Message = { role: string; content: string; incomplete?: boolean };

/** Keep the beginning and the continuation-bearing tail within the API budget. */
export function episodeConversationContext(messages: readonly Message[]) {
  return messages.filter((message) => !message.incomplete).slice(-8).map((message) => ({
    role: message.role as "user" | "assistant",
    content: message.content.length <= 1200 ? message.content
      : `${message.content.slice(0, 590)}\n[中间内容省略]\n${message.content.slice(-590)}`,
  }));
}

/** Resolve only a complete final A/B pair from the latest assistant turn. */
export function resolveEpisodeQuestion(value: string, messages: readonly Message[]): string {
  const clean = value.trim();
  if (!/^[ab]$/i.test(clean)) return clean;
  const latest = [...messages].reverse().find((message) => message.role === "assistant");
  if (!latest || latest.incomplete) return "";
  const pair = latest.content.match(/(?:^|\s)A[)）]\s*([^]+?)\s+B[)）]\s*([^]+?)\s*$/i);
  if (!pair) return "";
  const question = pair[clean.toUpperCase() === "A" ? 1 : 2].trim();
  return question.length >= 2 && question.length <= 500 ? question : "";
}

export function canSubmitEpisodeQuestion(value: string, messages: readonly Message[]): boolean {
  return resolveEpisodeQuestion(value, messages).length >= 2;
}
