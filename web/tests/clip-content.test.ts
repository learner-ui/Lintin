import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strip-types needs the source extension.
import { clipContentParagraphs } from "../app/dashboard/clips/[id]/clip-content.ts";

test("retains same-speaker source paragraphs and never prefixes ASR labels", () => {
  const sentences = [{ text: "第一句。", speaker: "A" }, { text: "第二句。", speaker: "A" }, { text: "新段落。", speaker: "A" }];
  const before = JSON.stringify(sentences);
  assert.deepEqual(clipContentParagraphs(sentences, ["0:0", "0:0", "0:1"]), ["第一句。第二句。", "新段落。"]);
  assert.deepEqual(clipContentParagraphs(sentences.slice(1), ["0:0", "0:1"]), ["第二句。", "新段落。"]);
  assert.equal(JSON.stringify(sentences), before);
});

test("keeps speaker changes and English word spacing with or without paragraph metadata", () => {
  const sentences = [{ text: "Hello.", speaker: "A" }, { text: "Welcome.", speaker: "A" }, { text: "Thanks.", speaker: "B" }];
  for (const ids of [undefined, [null, null, null], ["0:0", "0:0", "0:0"]]) {
    assert.deepEqual(clipContentParagraphs(sentences, ids), ["Hello. Welcome.", "Thanks."]);
  }
  assert.deepEqual(clipContentParagraphs([]), []);
});

test("renders Han ASR tokens as prose while preserving raw text, English spacing and paragraph breaks", () => {
  const sentences = [
    { text: "用 声 音 碰 撞 世界， 生 动 活 泼。", speaker: "A" },
    { text: "我 们 来 看 On Cloud 跑鞋和 AI 技术。\n下一段。", speaker: "A" },
    { text: "你好 世界。 English words stay separate.", speaker: "B" },
  ];
  const before = JSON.stringify(sentences);
  assert.deepEqual(clipContentParagraphs(sentences, ["0", "1", "2"]), [
    "用声音碰撞世界，生动活泼。",
    "我们来看 On Cloud 跑鞋和 AI 技术。\n下一段。",
    "你好 世界。 English words stay separate.",
  ]);
  assert.equal(JSON.stringify(sentences), before);
});
