import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { calculateTranscriptLocateDelta, calculateTranscriptScrollDelta, findActiveTranscriptSentence, findNearestTranscriptSentence } from "../app/dashboard/episodes/[id]/transcript/transcript-dom.ts";

const sentences = [
  { id: 1, start_seconds: 0, kind: "heading" },
  { id: 2, start_seconds: 4, kind: "sentence" },
  { id: 3, start_seconds: 9, kind: "sentence" },
  { id: 4, start_seconds: 9, kind: "sentence" },
  { id: 5, start_seconds: 20, kind: "heading" },
] as const;

test("finds the last active timed sentence with logarithmic ordered lookup", () => {
  assert.equal(findActiveTranscriptSentence(sentences, -1), undefined);
  assert.equal(findActiveTranscriptSentence(sentences, 8)?.id, 2);
  assert.equal(findActiveTranscriptSentence(sentences, 9)?.id, 4);
  assert.equal(findActiveTranscriptSentence(sentences, 99)?.id, 5);
});

test("finds the nearest timed sentence and can prefer spoken sentences", () => {
  assert.equal(findNearestTranscriptSentence(sentences, 2)?.id, 1);
  assert.equal(findNearestTranscriptSentence(sentences, 18)?.id, 5);
  assert.equal(findNearestTranscriptSentence(sentences, 18, true)?.id, 4);
  assert.equal(findNearestTranscriptSentence([], 8), null);
});

test("keeps short and tall transcript blocks inside the reading lane", () => {
  const readingBounds = { top: 100, bottom: 500 };
  assert.equal(
    calculateTranscriptScrollDelta({ top: 320, bottom: 360, height: 40 }, readingBounds, 0, 636),
    108,
  );
  assert.equal(
    calculateTranscriptScrollDelta({ top: 250, bottom: 640, height: 390 }, readingBounds),
    138,
  );
});

test("follow keeps successive phone sentences in the same reading position before they leave view", () => {
  const reading = { top: 128, bottom: 716 };
  for (const top of [212, 238, 290, 374]) {
    const sentence = { top, bottom: top + 50, height: 50 };
    const delta = calculateTranscriptScrollDelta(sentence, reading, 0, 956);
    assert.equal(sentence.top - delta, 956 / 3);
    assert.ok(sentence.bottom < reading.bottom, "the sentence was already fully visible");
  }
});

test("follow uses the transcript pane's viewport, independently of the main column", () => {
  const sentence = { top: 500, bottom: 555, height: 55 };
  const delta = calculateTranscriptScrollDelta(sentence, { top: 102, bottom: 811 }, 102, 636);
  assert.equal(sentence.top - delta, 314);
  assert.equal(calculateTranscriptScrollDelta({ top: 314, bottom: 369, height: 55 }, { top: 102, bottom: 811 }, 102, 636), 0);
});

test("follow bounds a tall bilingual sentence above the player in a short viewport", () => {
  const sentence = { top: 350, bottom: 590, height: 240 };
  const reading = { top: 136, bottom: 420 };
  const delta = calculateTranscriptScrollDelta(sentence, reading);
  assert.ok(sentence.top - delta >= reading.top + 12);
  assert.ok(sentence.bottom - delta <= reading.bottom - 12);
});

test("locate keeps a late quote and its paragraph below the pane heading", () => {
  const reading = { top: 102, bottom: 650 };
  const sentence = { top: 170, bottom: 200, height: 30 };
  const block = { top: 30, bottom: 240, height: 210 };
  const delta = calculateTranscriptLocateDelta(sentence, block, reading);
  assert.ok(block.top - delta >= reading.top + 12);
  assert.ok(block.bottom - delta <= reading.bottom - 12);
  assert.ok(sentence.top - delta > reading.top + 100);
});

test("locate prioritizes the quoted sentence when a paragraph exceeds the viewport", () => {
  const reading = { top: 140, bottom: 600 };
  const sentence = { top: 750, bottom: 798, height: 48 };
  const block = { top: 200, bottom: 1100, height: 900 };
  const delta = calculateTranscriptLocateDelta(sentence, block, reading);
  assert.ok(sentence.top - delta >= reading.top + 12);
  assert.ok(sentence.bottom - delta <= reading.bottom - 12);
  assert.equal(sentence.top - delta, 346);
});

test("locate includes translation height and stays deterministic on repeat", () => {
  const reading = { top: 102, bottom: 500 };
  const sentence = { top: 400, bottom: 580, height: 180 };
  const block = { top: 300, bottom: 620, height: 320 };
  const delta = calculateTranscriptLocateDelta(sentence, block, reading);
  assert.ok(block.top - delta >= 114);
  assert.ok(block.bottom - delta <= 488);
  assert.equal(calculateTranscriptLocateDelta(
    { ...sentence, top: sentence.top - delta, bottom: sentence.bottom - delta },
    { ...block, top: block.top - delta, bottom: block.bottom - delta }, reading,
  ), 0);
});

test("follow uses one third of the actual iPhone viewport below safe-area tabs", () => {
  for (const height of [667, 844, 956]) {
    const reading = { top: 190, bottom: height - 140 };
    const sentence = { top: 450, bottom: 480, height: 30 };
    const delta = calculateTranscriptScrollDelta(sentence, reading, 0, height);
    assert.equal(sentence.top - delta, height / 3);
  }
});
