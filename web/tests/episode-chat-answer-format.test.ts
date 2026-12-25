import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node's type-stripping tests require an explicit TypeScript extension.
import { normalizeEpisodeAnswer, episodeAnswerBlocks } from "../app/dashboard/episodes/[id]/episode-chat-answer-format.ts";

test("normalizes Podwise-style recommendation heading and A/B lines", () => {
  const output = normalizeEpisodeAnswer("正文\n\n你是否想了解： A) 国内影响？ B) 海外影响？");
  assert.equal(output, "正文\n\n---\n\n**您是否想了解：**\nA) 国内影响？\nB) 海外影响？");
});

test("normalizes bold recommendation heading", () => {
  assert.match(normalizeEpisodeAnswer("**您是否想了解：**\nA) 一个问题？\nB) 另一个问题？"), /\*\*您是否想了解：\*\*\nA\)/);
});

test("inline and spaced legacy suffixes render the same compact three-line block", () => {
  const variants = [
    "你是否想了解： A) 国内影响？ B) 海外影响？",
    "**您是否想了解：**\nA) 国内影响？\nB) 海外影响？",
    "您是否想了解：\n\nA) 国内影响？\n\nB) 海外影响？",
  ];
  for (const suffix of variants) {
    assert.deepEqual(episodeAnswerBlocks(`正文。[14]\n\n${suffix}`), [
      { kind: "paragraph", text: "正文。[14]" },
      { kind: "divider" },
      { kind: "follow-ups", heading: "您是否想了解：", items: ["A) 国内影响？", "B) 海外影响？"] },
    ]);
  }
});

test("preserves bold sections, lists, source identifiers and ordinary soft paragraph breaks", () => {
  assert.deepEqual(episodeAnswerBlocks("**1. 业务变化**\n介绍。[14]\n\n- **管理**：事实。[14]\n- **财报**：事实。[15]\n\n**2. 影响**\n\n- 行业人士认为有帮助。[16]"), [
    { kind: "paragraph", text: "**1. 业务变化** 介绍。[14]" },
    { kind: "unordered", items: ["**管理**：事实。[14]", "**财报**：事实。[15]"] },
    { kind: "paragraph", text: "**2. 影响**" },
    { kind: "unordered", items: ["行业人士认为有帮助。[16]"] },
  ]);
});

test("keeps one existing separator, English labels and full-width choice punctuation", () => {
  const source = "The answer.[1]\n\n---\n\n**Would you like to explore:**\nA） Why?\nB） How?";
  const blocks = episodeAnswerBlocks(source);
  assert.equal(blocks.filter((block) => block.kind === "divider").length, 1);
  assert.deepEqual(blocks.at(-1), { kind: "follow-ups", heading: "Would you like to explore:", items: ["A） Why?", "B） How?"] });
  assert.equal(normalizeEpisodeAnswer(normalizeEpisodeAnswer(source)), normalizeEpisodeAnswer(source));
});

test("does not reinterpret A/B in body prose or invent missing choices during streaming", () => {
  const source = "比较 A) 甲方案与 B) 乙方案。\n\n节目说‘你是否想了解：’只是引用。[2]";
  assert.equal(normalizeEpisodeAnswer(source), source);
  const partial = episodeAnswerBlocks("正文。[1]\n\n您是否想了解：\nA) 当前话题");
  assert.deepEqual(partial.at(-1), { kind: "follow-ups", heading: "您是否想了解：", items: ["A) 当前话题"] });
  assert.ok(!normalizeEpisodeAnswer("普通回答。[1]").includes("是否想了解"));
});

test("retains existing Markdown heading and ordered-list support", () => {
  assert.deepEqual(episodeAnswerBlocks("### 主题\n\n1. 第一项\n2. 第二项\n\n结束。"), [
    { kind: "heading", level: 3, text: "主题" },
    { kind: "ordered", items: ["第一项", "第二项"] },
    { kind: "paragraph", text: "结束。" },
  ]);
});
