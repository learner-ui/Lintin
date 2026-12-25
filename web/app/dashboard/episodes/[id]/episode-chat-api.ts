// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- Shared Web/Mobile configs differ; suppress only the Node-compatible import extension.
// @ts-ignore -- Node tests need .ts; Web and Mobile differ on allowImportingTsExtensions.
import { validateAskResultResponse } from "../../../../../packages/podcast-domain/src/api-response-validators.ts";
import type { AskAnswer, Citation } from "../../ask/ask-types.ts";

export type EpisodeChatRequest = {
  episode_id: number;
  question: string;
  provider_id?: number;
  context: { role: "user" | "assistant"; content: string }[];
};

export async function streamEpisodeAnswer(
  request: EpisodeChatRequest,
  signal: AbortSignal,
  onProgress: (answer: string, citations: Citation[]) => void,
  transport: typeof fetch = fetch,
): Promise<AskAnswer> {
  const response = await transport("/api/ask/stream", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(typeof payload?.detail === "string" ? payload.detail : `请求失败：${response.status}`);
  }
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    throw new Error("对话连接没有返回流式回复，请重试。");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let citations: Citation[] = [];
  let result: AskAnswer | null = null;
  let cancelPromise: Promise<void> | null = null;
  const cancelReader = () => {
    cancelPromise ??= reader.cancel(signal.aborted ? signal.reason : undefined).catch(() => undefined);
    return cancelPromise;
  };
  if (signal.aborted) {
    void cancelReader();
  } else {
    signal.addEventListener("abort", cancelReader, { once: true });
  }
  const consume = (frame: string) => {
    const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    const event: unknown = JSON.parse(data);
    if (!event || typeof event !== "object" || !("type" in event)) throw new Error("无效的对话事件。");
    if (event.type === "sources" && "citations" in event) {
      const source = validateAskResultResponse<AskAnswer>({
        question: request.question, answer: "", mode: "streaming", citations: event.citations,
      }, "EpisodeChat.sources");
      if (source.citations.some((item) => item.episode_id !== request.episode_id)) throw new Error("对话来源与当前节目不一致。");
      citations = source.citations;
    } else if (event.type === "delta" && "text" in event && typeof event.text === "string") {
      answer += event.text;
      onProgress(answer, citations);
    } else if (event.type === "error") {
      throw new Error("message" in event && typeof event.message === "string" ? event.message : "回答未能完成，请重试。");
    } else if (event.type === "done" && "result" in event) {
      result = validateAskResultResponse<AskAnswer>(event.result, "EpisodeChat.done");
      if (result.citations.some((item) => item.episode_id !== request.episode_id)) throw new Error("对话来源与当前节目不一致。");
    } else {
      throw new Error("无效的对话事件。");
    }
  };
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      // Normalize after joining chunks: CR and LF can arrive in separate network reads.
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        consume(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
      if (result) return result;
      if (done) break;
    }
    throw new Error("回复连接中断，请重试。");
  } finally {
    signal.removeEventListener("abort", cancelReader);
    await cancelReader();
    try {
      reader.releaseLock();
    } catch {
      // Ignore if lock was already released during stream teardown.
    }
  }
}
