import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type-stripping loader.
import { streamEpisodeAnswer } from "../app/dashboard/episodes/[id]/episode-chat-api.ts";

const citation = { episode_id: 7, episode_title: "本期", podcast_title: "播客", start_seconds: 12, text: "原文" };
const result = { question: "这一期讲什么？", answer: "这期讨论雨水。[1]", mode: "ai-grounded-retrieval", citations: [citation] };
const request = { episode_id: 7, question: result.question, context: [] };
const encode = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);

test("shows partial Unicode replies before done and keeps the source scope", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  const transport: typeof fetch = async (url, init) => {
    assert.equal(url, "/api/ask/stream");
    assert.equal(JSON.parse(String(init?.body)).episode_id, 7);
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  };
  const partial: string[] = [];
  let finish = false;
  const promise = streamEpisodeAnswer(request, new AbortController().signal, (answer, sources) => {
    partial.push(answer);
    assert.equal(sources[0].start_seconds, 12);
  }, transport).then((value) => { finish = true; return value; });
  controller.enqueue(encode({ type: "sources", citations: [citation] }));
  const bytes = encode({ type: "delta", text: "这期" });
  controller.enqueue(bytes.slice(0, bytes.length - 8));
  controller.enqueue(bytes.slice(bytes.length - 8));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(partial, ["这期"]);
  assert.equal(finish, false);
  controller.enqueue(encode({ type: "delta", text: "讨论雨水。[1]" }));
  controller.enqueue(encode({ type: "done", result }));
  assert.deepEqual(await promise, result);
});

test("a closed stream without done stays incomplete", async () => {
  const transport: typeof fetch = async () => new Response(encode({ type: "delta", text: "还没结束" }), { headers: { "Content-Type": "text/event-stream" } });
  await assert.rejects(streamEpisodeAnswer(request, new AbortController().signal, () => undefined, transport), /中断/);
});

test("rejects another episode's citations", async () => {
  const transport: typeof fetch = async () => new Response(encode({ type: "sources", citations: [{ ...citation, episode_id: 8 }] }), { headers: { "Content-Type": "text/event-stream" } });
  await assert.rejects(streamEpisodeAnswer(request, new AbortController().signal, () => undefined, transport), /不一致/);
});

test("provider errors remain retryable errors, not successful extractive answers", async () => {
  const transport: typeof fetch = async () => new Response(encode({ type: "error", message: "回答未能完成" }), { headers: { "Content-Type": "text/event-stream" } });
  await assert.rejects(streamEpisodeAnswer(request, new AbortController().signal, () => undefined, transport), /未能完成/);
});

test("handles CRLF split across network chunks", async () => {
  const bytes = `data: ${JSON.stringify({ type: "done", result })}\r\n\r\n`;
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    for (const char of bytes) controller.enqueue(new TextEncoder().encode(char));
    controller.close();
  } });
  const transport: typeof fetch = async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  assert.deepEqual(await streamEpisodeAnswer(request, new AbortController().signal, () => undefined, transport), result);
});

test("stop cancels a waiting reader without accepting a late reply", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const transport: typeof fetch = async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  const controller = new AbortController();
  const pending = streamEpisodeAnswer(request, controller.signal, () => assert.fail("late delta"), transport);
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled, true);
});
