import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { detectTranscriptDisplayLanguage, groupTranscriptBlocks, transcriptReadingUnits, splitTranscriptDisplayText, transcriptDisplayText } from "../lib/transcript-blocks.ts";

type FixtureSentence = {
  id: number;
  start_seconds: number;
  end_seconds: number;
  text: string;
  speaker: string;
  kind: "sentence";
};

function sentence(id: number, start: number, text: string, speaker: string): FixtureSentence {
  return { id, start_seconds: start, end_seconds: start + 0.4, text, speaker, kind: "sentence" };
}

test("one legacy record gets readable mobile paragraphs without changing its timed anchor", () => {
  const value = Array.from({ length: 30 }, (_, i) => `这是第${i}句完整原文。每个事实与限定条件都必须保持原来的顺序，不可以遗漏或重复。`).join("");
  const original = sentence(7, 10, value, "A");
  const compact = splitTranscriptDisplayText(value, { language: "zh-Hans", compact: true });
  const desktop = splitTranscriptDisplayText(value, { language: "zh-Hans" });
  assert.ok(compact.length > desktop.length);
  assert.ok(compact.every(part => [...part].length <= 130));
  assert.equal(compact.join(""), value);
  assert.equal(desktop.join(""), value);
  assert.deepEqual(groupTranscriptBlocks([original], { language: "zh-Hans", compact: true })[0].sentences, [original]);
  assert.deepEqual(splitTranscriptDisplayText("完整短句。", { compact: true }), ["完整短句。"]);
});

test("long translated and unpunctuated text preserves graphemes, spaces and all characters", () => {
  for (const value of [
    "An English sentence includes Dr. Smith, decimal 3.14 and every original qualifier. ".repeat(35),
    "连续的原文没有标点也必须按阅读区域分段".repeat(50),
    "组合字符e\u0301和家庭👩🏽‍💻保持完整。".repeat(70),
  ]) {
    const parts = splitTranscriptDisplayText(value, { compact: true });
    assert.ok(parts.length > 1);
    assert.equal(parts.join(""), value);
    const starts = new Set([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].map(p => p.index));
    let offset = 0;
    for (const part of parts) { assert.ok(starts.has(offset)); offset += part.length; }
  }
  assert.equal(transcriptDisplayText("中 文 ， 保 留 原 句 。"), "中文，保留原句。");
});

test("compact Chinese paragraphs regroup intact anchors, including translations and speaker changes", () => {
  const input = Array.from({ length: 18 }, (_, i) => sentence(i + 1, i * 4,
    "这是一个用于验证手机阅读密度的完整句子。", i < 12 ? "speaker_0" : "speaker_1"));
  const before = structuredClone(input);
  const desktop = groupTranscriptBlocks(input, { language: "zh-Hans" });
  const mobile = groupTranscriptBlocks(input, { language: "zh-Hans", compact: true });
  assert.ok(mobile.length > desktop.length);
  assert.deepEqual(mobile.flatMap(block => block.sentences), input);
  assert.deepEqual(input, before);
  assert.equal(mobile.filter(block => block.startsSpeakerTurn).length, 2);
  assert.ok(mobile.every(block => block.sentences.map(s => s.text).join("").length <= 140));
  const translated = groupTranscriptBlocks(input, { language: "zh-Hans", compact: true, textForSentence: () => "译文。" });
  assert.ok(translated.length < mobile.length);
  const oversized = sentence(99, 100, "完整长句".repeat(60) + "。", "speaker_2");
  assert.deepEqual(groupTranscriptBlocks([oversized], { language: "zh-Hans", compact: true })[0].sentences, [oversized]);
  assert.deepEqual(groupTranscriptBlocks(input, { language: "en", compact: true }), groupTranscriptBlocks(input, { language: "en" }));
});

test("keeps every timed sentence exactly once while emitting fewer reading blocks", () => {
  const input = [
    sentence(1, 0, "This is the first complete thought with enough context for a readable paragraph.", "speaker_0"),
    sentence(2, 1, "It continues with another complete sentence and some additional useful detail.", "speaker_0"),
    sentence(3, 2, "A third sentence completes the visual paragraph without changing its playback anchor.", "speaker_0"),
    sentence(4, 3, "The next paragraph keeps the same speaker but receives its own visual time row.", "speaker_0"),
  ];

  const blocks = groupTranscriptBlocks(input);
  assert.ok(blocks.length < input.length);
  assert.deepEqual(blocks.flatMap((block) => block.sentences.map((item) => item.id)), [1, 2, 3, 4]);
  assert.equal(blocks.filter((block) => block.startsSpeakerTurn).length, 1);
});

test("does not emit unfinished boundary fragments as standalone blocks", () => {
  const input = [
    sentence(1, 0, "They want to create their own thing.", "speaker_1"),
    sentence(2, 0.45, "So-", "speaker_1"),
    sentence(3, 0.7, "The Llama is genuinely important.", "speaker_0"),
    sentence(4, 1.2, "We built this concept called an AI factory.", "speaker_0"),
    sentence(5, 1.8, "It lets many teams preserve their institutional knowledge and build AI.", "speaker_0"),
  ];

  const blocks = groupTranscriptBlocks(input);
  assert.equal(blocks.some((block) => block.sentences.length === 1 && block.sentences[0].text === "So-"), false);
  assert.equal(blocks.flatMap((block) => block.sentences).find((item) => item.id === 2)?.speaker, "speaker_1");
});

test("preserves a complete short reply at a genuine speaker change", () => {
  const blocks = groupTranscriptBlocks([
    sentence(1, 0, "Mark, welcome to your first conference.", "speaker_0"),
    sentence(2, 1, "Hi.", "speaker_1"),
    sentence(3, 2, "How do you see the advances of generative AI today?", "speaker_0"),
  ]);

  const reply = blocks.find((block) => block.sentences.some((item) => item.id === 2));
  assert.equal(reply?.sentences.length, 1);
  assert.equal(reply?.startsSpeakerTurn, true);
  assert.equal(reply?.speaker, "speaker_1");
});

test("uses language-neutral reading units for CJK transcripts", () => {
  assert.ok(transcriptReadingUnits("生成式人工智能正在改变内容生产方式。") >= 8);
  assert.equal(transcriptReadingUnits("生 动 早 咖 啡 与 你 轻 松 同 步 日 常 生 活。"), 8);
  assert.equal(transcriptReadingUnits("Hi."), 1);
});

test("detects source display language and keeps English blocks shorter than Chinese blocks", () => {
  const english = [
    sentence(1, 0, "All right, everybody, welcome back to your favorite podcast.", "speaker_0"),
    sentence(2, 1, "It's the All-In podcast.", "speaker_0"),
    sentence(3, 2, "It's the summer.", "speaker_0"),
    sentence(4, 3, "It's August 6th.", "speaker_0"),
    sentence(5, 4, "Having a hard time getting a quorum here, but David is here.", "speaker_0"),
    sentence(6, 5, "David is back, our Sultan of Science.", "speaker_0"),
    sentence(7, 6, "How you doing, brother?", "speaker_0"),
  ];
  const chinese = Array.from({ length: 7 }, (_, index) => sentence(
    index + 1,
    index,
    "这是用于验证中文逐字稿段落密度的完整句子，应该保留更多连续内容。",
    "speaker_0",
  ));

  assert.equal(detectTranscriptDisplayLanguage(english), "en");
  assert.equal(detectTranscriptDisplayLanguage(chinese), "zh-Hans");
  const englishBlocks = groupTranscriptBlocks(english, { language: "en" });
  const chineseBlocks = groupTranscriptBlocks(chinese, { language: "zh-Hans" });
  assert.ok(englishBlocks.length > chineseBlocks.length);
  assert.ok(englishBlocks.every((block) => (
    block.sentences.length <= 2
    || transcriptReadingUnits(block.sentences.at(-1)?.text || "") <= 5
  )));
});

test("keeps Simplified Chinese as the target for short and mixed English transcripts", () => {
  assert.equal(detectTranscriptDisplayLanguage([
    sentence(1, 0, "Hi, welcome back to the show.", "speaker_0"),
  ]), "en");
  assert.equal(detectTranscriptDisplayLanguage([
    sentence(1, 0, "Today we discuss AI agents and 中国市场.", "speaker_0"),
    sentence(2, 1, "The conversation remains entirely in English.", "speaker_0"),
  ]), "en");
});

test("keeps an English source dominant when Han text is only a minority", () => {
  const mixedEnglish = [
    sentence(1, 0, "The interview compares AI agents with traditional software workflows and explains why the shift matters.", "speaker_0"),
    sentence(2, 1, "The guest also mentions 中国市场 and a few translated product names, but the spoken language remains English.", "speaker_0"),
  ];
  assert.equal(detectTranscriptDisplayLanguage(mixedEnglish), "en");
});

test("does not glue a short English fragment to an oversized following sentence", () => {
  const blocks = groupTranscriptBlocks([
    sentence(1, 0, "With generative AI,", "speaker_0"),
    sentence(2, 1, "I think we're gonna quickly move into this zone where not only is the majority of the content recommended to you from things in the world that match your interests, but much of it will also be created with these tools in the future.", "speaker_0"),
  ], { language: "en" });
  assert.deepEqual(blocks.map((block) => block.sentences.map((item) => item.id)), [[1], [2]]);
  assert.ok(blocks[1].sentences.length === 1);
});

test("merges short English continuations inside a speaker turn without merging a speaker reply", () => {
  const blocks = groupTranscriptBlocks([
    sentence(1, 0, "The first thought is long enough to anchor a readable English block.", "speaker_0"),
    sentence(2, 1, "Oh, here we go. Um,", "speaker_0"),
    sentence(3, 2, "it works in video now as well and the result is much faster.", "speaker_0"),
    sentence(4, 3, "Yeah.", "speaker_1"),
  ], { language: "en" });

  assert.equal(blocks.some((block) => block.sentences.length === 1 && block.sentences[0].text === "Oh, here we go. Um,"), false);
  assert.equal(blocks.some((block) => block.sentences.length === 1 && block.sentences[0].text === "Yeah."), true);
  assert.deepEqual(blocks.flatMap((block) => block.sentences.map((item) => item.id)), [1, 2, 3, 4]);
});

test("packs translation-only blocks using the text that is actually displayed", () => {
  const source = Array.from({ length: 7 }, (_, index) => sentence(
    index + 1,
    index,
    "This is a deliberately long English source sentence with enough words and context to exercise the paragraph threshold while keeping the immutable playback anchor attached to the same timed sentence.",
    "speaker_0",
  ));
  const translated = new Map(source.map((item) => [item.id, "这是中文句子。"]));
  const blocks = groupTranscriptBlocks(source, {
    language: "zh-Hans",
    textForSentence: (item) => translated.get(item.id) || item.text,
  });
  const sourceUnits = groupTranscriptBlocks(source, { language: "zh-Hans" });
  assert.ok(blocks.length < sourceUnits.length);
  assert.deepEqual(blocks.flatMap((block) => block.sentences.map((item) => item.id)), [1, 2, 3, 4, 5, 6, 7]);
});
