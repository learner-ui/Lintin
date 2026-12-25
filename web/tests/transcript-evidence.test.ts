import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { resolveTranscriptEvidence, resolveTranscriptQuoteStart, resolveTranscriptSectionEvidence } from "../lib/transcript-evidence.ts";

const sentences = [
  {
    start_seconds: 35.532,
    text: "8月19号，宇树科技正式上市，当天的股价上涨了百分之四百六十，总市值超过三千四百亿元。",
    kind: "sentence" as const,
  },
  {
    start_seconds: 95.075,
    text: "朱雀三号也成为了长征十号以之后，中国第二款成功回收的火箭，同时它也是国内首个成功在陆地回收的运载火箭。",
    kind: "sentence" as const,
  },
];

test("resolves a knowledge quote to corrected transcript evidence", () => {
  const match = resolveTranscriptEvidence(
    "8月19号，宇树科技正式上市，当天股价上涨百分之四百六十，总市值超过三千四百亿元。",
    sentences,
  );

  assert.equal(match?.startSeconds, 35.532);
  assert.ok((match?.score ?? 0) >= 0.8);
  assert.ok((match?.contiguousCharacters ?? 0) >= 10);
});

test("respects chronological evidence floors", () => {
  assert.equal(
    resolveTranscriptEvidence(sentences[0].text, sentences, { afterSeconds: 80 }),
    null,
  );
});

test("does not fabricate a timestamp for an unrelated generated quote", () => {
  assert.equal(
    resolveTranscriptEvidence("这是一条逐字稿从未讨论过的量子医学结论。", sentences),
    null,
  );
});

test("resolves a summarized outline section from multiple faithful evidence anchors", () => {
  const match = resolveTranscriptSectionEvidence(
    "蓝箭航天完成中国首次陆地火箭回收 朱雀三号成为中国第二款成功回收的火箭和国内首个陆地回收运载火箭",
    sentences,
  );

  assert.equal(match?.startSeconds, 95.075);
  assert.ok((match?.score || 0) >= 8);
});

test("does not assign section time when evidence anchors are absent", () => {
  assert.equal(resolveTranscriptSectionEvidence("火星天气与海底考古", sentences), null);
});

test("a quote inside a source paragraph starts at its real timed sentence", () => {
  const source = [
    { start_seconds: 350, text: "今年二季度相关收入占比超过一半。" },
    { start_seconds: 368.18, text: "AI服务器需求的季节性波动相对比较小，" },
    { start_seconds: 373.2, text: "能够抵消手机等消费电子产品的淡旺季起伏。" },
  ];
  const result = resolveTranscriptQuoteStart(
    "AI 服务器需求的季节性波动相对比较小，能够抵消手机等消费电子产品的淡旺季起伏。",
    source, { nearSeconds: 350 },
  );
  assert.equal(result?.startSeconds, 368.18);
  assert.equal(result?.sentence, source[1]);
});

test("quote anchors reject gaps and use source time to disambiguate repeated words", () => {
  const quote = "服务只在部分城市试运行，尚未全面推广。";
  const source = [{ start_seconds: 20, text: quote }, { start_seconds: 100, text: quote }];
  assert.equal(resolveTranscriptQuoteStart(quote, source), null);
  assert.equal(resolveTranscriptQuoteStart(quote, source, { nearSeconds: 90 })?.startSeconds, 100);
  assert.equal(resolveTranscriptQuoteStart(quote, source, { afterSeconds: 101 }), null);
  assert.equal(resolveTranscriptQuoteStart("服务只在部分城市试运行，已经全面推广。", source), null);
  assert.equal(resolveTranscriptQuoteStart("服务只在部分城市试运行，尚未全面推广。", [
    { start_seconds: 20, text: "服务只在部分城市试运行，中间还有必要条件，尚未全面推广。" },
  ]), null);
});
